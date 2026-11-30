import { type Anchor, type Comment, type Montage, montageDuration, type Point, type Region, resolveAnchor, type TimelineProps } from "@cezane/core";
import { TimelineView } from "@cezane/remotion/src/Timeline";
import { Player, type PlayerRef } from "@remotion/player";
import { ArrowUp, MessageCircle, MousePointer2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { brandUrl, post } from "../api";
import { playhead, useApp, useFrame, usePreview } from "../store";
import { PendingStrip, usePasted } from "../ui/attachments";
import { clock } from "../ui/format";
import { Resizer, usePanelSize } from "../ui/Resizer";
import { attempt } from "../ui/toast";
import { commentAvatar, shotsOf } from "./clips";
import { clearLive, settle, useLive, withLive } from "./live";
import { Timeline } from "./Timeline";

type Draft =
  | { kind: "pin"; pin: Point; frame: number }
  | { kind: "region"; region: Region; frame: number }
  | { kind: "range"; frame: number; frameEnd?: number };

const STAGE_TOP = 76; // under the floating view switcher (top 12, 40 high) and the reel pill

/**
 * The montage, live: the Remotion player plays the `Timeline` composition itself (the same code as
 * the export), on the proxies. Every change shows at once; nothing is rendered to watch it.
 */
export function MontageView() {
  const { state, ui, setUi } = useApp();
  const preview = usePreview(state);
  const dock = usePanelSize("timeline", 232, 160, () => Math.round(window.innerHeight * 0.6));
  // A new state comes with every job progress: the player only gets a new montage with a new revision.
  const montage = useMemo(() => state?.montage, [state?.montage.id, state?.revision, state?.montage.name]); // eslint-disable-line react-hooks/exhaustive-deps
  // The player shows the Properties panel's changes as they are made, before the server has them.
  const live = useLive();
  const shown = useMemo(() => (montage ? withLive(montage, live) : undefined), [montage, live]);
  useEffect(() => {
    if (state) settle(state.revision);
  }, [state?.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => clearLive, [montage?.id]);
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<PlayerRef>(null);
  const [box, setBox] = useState({ w: 400, h: 700 });
  const [draft, setDraft] = useState<Draft & { at: { x: number; y: number } }>();
  const [rate, setRate] = useState(1);
  const fps = montage?.settings.fps ?? 30;
  const dims = montage?.settings ?? { width: 1080, height: 1920 };
  const duration = montage ? montageDuration(montage) : 0;
  const empty = duration === 0;

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    // Room for the frame: the view switcher and the label above (STAGE_TOP + 20), the floating toolbar below.
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth - 64, h: el.clientHeight - STAGE_TOP - 20 - 72 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Player API: frame-accurate seek/step, wired to the playhead store.
  useEffect(() => {
    const p = player.current;
    if (!p || empty) return;
    const max = Math.max(0, duration - 1);
    const onFrame = (e: { detail: { frame: number } }) => playhead.set(e.detail.frame, p.isPlaying());
    const onState = () => playhead.set(p.getCurrentFrame(), p.isPlaying());
    p.addEventListener("frameupdate", onFrame);
    p.addEventListener("play", onState);
    p.addEventListener("pause", onState);
    p.addEventListener("ended", onState);
    p.addEventListener("seeked", onState);
    // Keep the frame the timeline shows (another reel, a shorter montage after a cut).
    const f = Math.min(playhead.get(), max);
    if (f !== p.getCurrentFrame()) p.seekTo(f);
    playhead.register({
      seek: (frame) => {
        const clamped = Math.max(0, Math.min(max, Math.round(frame)));
        p.seekTo(clamped);
        playhead.set(clamped);
      },
      toggle: () => p.toggle(),
      playing: () => p.isPlaying(),
    });
    return () => {
      p.removeEventListener("frameupdate", onFrame);
      p.removeEventListener("play", onState);
      p.removeEventListener("pause", onState);
      p.removeEventListener("ended", onState);
      p.removeEventListener("seeked", onState);
      playhead.register(undefined);
    };
  }, [empty, duration, montage?.id]);

  const claudeEditing = useRef(false);
  claudeEditing.current = Boolean(state?.claude.running && state.claude.montageId === montage?.id && !state.claude.takes);

  // Transport keys: Space, ←/→, J/K/L.
  useEffect(() => {
    let rewind: ReturnType<typeof setInterval> | undefined;
    const stopRewind = () => {
      clearInterval(rewind);
      rewind = undefined;
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      // ⌘Z / Ctrl+Z: undo the last change of the montage (a new revision, nothing is lost), from
      // any panel; not while Claude edits this reel (its repeated-takes pass leaves it free).
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (!claudeEditing.current) void attempt(() => post("/api/undo"), "Modification annulée");
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      const p = player.current;
      if (!p) return;
      const k = e.key.toLowerCase();
      if (e.key === " ") {
        e.preventDefault();
        stopRewind();
        playhead.toggle();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        p.pause();
        playhead.seek(playhead.get() + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1));
      } else if (k === "k") {
        stopRewind();
        p.pause();
      } else if (k === "l") {
        stopRewind();
        if (p.isPlaying()) setRate((r) => Math.min(4, r * 2));
        else {
          setRate(1);
          p.play();
        }
      } else if (k === "j") {
        p.pause();
        stopRewind();
        rewind = setInterval(() => {
          const f = playhead.get() - 1;
          if (f <= 0) stopRewind();
          playhead.seek(f);
        }, 1000 / fps);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      stopRewind();
      window.removeEventListener("keydown", onKey);
    };
  }, [fps]);

  // Screen size: fit the montage aspect ratio.
  const aspect = dims.width / dims.height;
  const screenH = Math.max(120, Math.min(box.h, box.w / aspect));
  const screenW = screenH * aspect;

  const openComposer = useCallback((d: Draft, at: { x: number; y: number }) => {
    player.current?.pause();
    setDraft({ ...d, at });
  }, []);

  const submit = async (text: string, attachments: string[]) => {
    if (!draft || !montage || !state) return;
    // On the montage as it is now; the server renders the snapshot of that exact frame.
    const anchor: Anchor = {
      kind: "montage",
      montageId: montage.id,
      revision: state.revision,
      frame: draft.frame,
      ...(draft.kind === "pin" ? { pin: draft.pin } : draft.kind === "region" ? { region: draft.region } : { frameEnd: draft.frameEnd }),
    };
    const c = await attempt(() => post<Comment>("/api/comments", { anchor, text, attachments }));
    if (c) setUi({ commentId: c.id, panel: "comments" });
    setDraft(undefined);
  };

  const inputProps = useMemo<TimelineProps | undefined>(
    () => (shown ? { montage: shown, assets: preview?.assets ?? {}, luts: preview?.luts, audio: true } : undefined),
    [shown, preview],
  );

  return (
    <>
      <div className="cv" ref={stage}>
        {empty || !inputProps ? (
          <div className="no-version">
            <img src={brandUrl("mood-montage.png")} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />
            <div className="t13 s">Le montage est vide</div>
            <div>Importe des rushes, puis demande un montage à Claude.</div>
          </div>
        ) : (
          <div className="stage" style={{ paddingTop: STAGE_TOP }}>
            <Screen
              montage={montage!}
              w={screenW}
              h={screenH}
              stageRef={stage}
              onDraft={openComposer}
              draft={draft}
              preparing={state?.preparing.length ?? 0}
              player={
                <Player
                  ref={player}
                  component={TimelineView}
                  inputProps={inputProps}
                  durationInFrames={Math.max(1, duration)}
                  fps={fps}
                  compositionWidth={dims.width}
                  compositionHeight={dims.height}
                  style={{ width: screenW, height: screenH }}
                  controls={false}
                  clickToPlay={false}
                  doubleClickToFullscreen={false}
                  spaceKeyToPlayOrPause={false}
                  moveToBeginningWhenEnded={false}
                  // Each shot (image and sound) is mounted 2 s before it starts, hidden and already on its
                  // first frame: without it, the player stops at the cut while the next shot loads
                  // (never in an export). A premounted shot holds still: it costs a decoder, not decoding.
                  defaultPremountInSeconds={2}
                  playbackRate={rate}
                  acknowledgeRemotionLicense
                />
              }
            />
          </div>
        )}
        {draft && <Composer draft={draft} fps={fps} onCancel={() => setDraft(undefined)} onSubmit={submit} />}
        <Toolbar />
      </div>
      <div className="dock-b" style={{ height: dock.size }}>
        <Resizer edge="top" panel={dock} grip />
        <Timeline
          montage={montage}
          changes={state?.session?.changed}
          preparing={state?.preparing}
          onRangeComment={(a, b) => {
            const r = stage.current?.getBoundingClientRect();
            openComposer(b > a ? { kind: "range", frame: a, frameEnd: b } : { kind: "range", frame: a }, { x: (r?.width ?? 600) / 2 - 132, y: (r?.height ?? 600) - 240 });
            playhead.seek(a);
          }}
        />
      </div>
    </>
  );
}

type ScreenProps = {
  montage: Montage;
  w: number;
  h: number;
  player: React.ReactNode;
  preparing: number;
  stageRef?: React.RefObject<HTMLDivElement | null>;
  onDraft?: (d: Draft, at: { x: number; y: number }) => void;
  draft?: Draft;
};

function Screen({ montage, w, h, player, preparing, stageRef, onDraft, draft }: ScreenProps) {
  const { ui, setUi, state } = useApp();
  const frame = useFrame();
  const overlay = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Region>();
  const interactive = true;
  const fps = montage.settings.fps;

  const norm = (e: { clientX: number; clientY: number }) => {
    const r = overlay.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };

  const onDown = (e: React.PointerEvent) => {
    if (!interactive) return;
    if (ui.tool !== "comment") {
      playhead.toggle();
      return;
    }
    const a = norm(e);
    const f = playhead.get();
    const move = (ev: PointerEvent) => {
      const b = norm(ev);
      setRect({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setRect(undefined);
      const b = norm(ev);
      const s = stageRef?.current?.getBoundingClientRect();
      const at = s ? { x: Math.min(s.width - 276, ev.clientX - s.left + 24), y: Math.min(s.height - 150, Math.max(8, ev.clientY - s.top - 40)) } : { x: 20, y: 20 };
      const dist = Math.hypot((b.x - a.x) * w, (b.y - a.y) * h);
      if (dist < 6) onDraft?.({ kind: "pin", pin: a, frame: f }, at);
      else onDraft?.({ kind: "region", region: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }, frame: f }, at);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Pins and zones of the comments around the current frame (±0.5 s, or inside their range).
  const visible = interactive
    ? (state?.comments ?? []).flatMap((c) => {
        if (c.anchor.kind !== "montage" || (!c.anchor.pin && !c.anchor.region)) return [];
        const r = montage ? resolveAnchor(c.anchor, montage) : { frame: c.anchor.frame, frameEnd: c.anchor.frameEnd, status: "same" };
        if (r.status === "removed") return [];
        const inside = r.frameEnd !== undefined ? frame >= r.frame && frame <= r.frameEnd : Math.abs(frame - r.frame) <= fps / 2;
        return inside || ui.commentId === c.id && Math.abs(frame - r.frame) <= fps ? [c] : [];
      })
    : [];

  // Label above the frame: the time, then what is said at the playhead; what is being prepared.
  const shots = useMemo(() => shotsOf(montage), [montage]);
  const shot = shots.find((s) => frame >= s.clip.start && frame < s.clip.start + s.clip.duration);

  return (
    <div className="fw">
      <div className="fl" style={{ maxWidth: w }}>
        <b>{clock(frame, fps)}</b>
        <span className="ell">{shot?.phrase ?? ""}</span>
        {preparing > 0 && (
          <span className="c2 prep" title="Détourage ou voix en préparation : ces plans s'affichent tels quels en attendant">
            préparation · {preparing}
          </span>
        )}
      </div>
    <div className="fr" style={{ width: w, height: h, overflow: "visible" }}>
      <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>{player}</div>
      <div style={{ position: "absolute", inset: 0 }}>
        <div ref={overlay} className={`overlay ${interactive ? ui.tool : ""}`} onPointerDown={onDown}>
          {visible.map((c) => <Mark key={c.id} c={c} active={ui.commentId === c.id} onClick={() => setUi({ commentId: c.id, panel: "comments" })} />)}
          {rect && <div className="zone draft-rect" style={pct(rect)} />}
          {draft?.kind === "region" && <div className="zone draft-rect" style={pct(draft.region)} />}
          {draft?.kind === "pin" && (
            <div className="pin on" style={{ left: `${draft.pin.x * 100}%`, top: `${draft.pin.y * 100}%` }}>
              <span className="av me">P</span>
            </div>
          )}
        </div>
      </div>
    </div>
    </div>
  );
}

const pct = (r: Region) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });

/** A comment on the frame: Figma's pin (round, sharp bottom-left corner), plus its zone if it has one. */
function Mark({ c, active, onClick }: { c: Comment; active: boolean; onClick: () => void }) {
  if (c.anchor.kind !== "montage") return null;
  const av = commentAvatar(c);
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  const pin = (style?: React.CSSProperties) => (
    <div className={`pin ${active ? "on" : ""}`} style={style} onPointerDown={stop} onClick={onClick} title={c.text}>
      <span className={`av ${av.cls}`}>{av.letter}</span>
    </div>
  );
  if (c.anchor.region)
    return (
      <div className={`zone ${active ? "on" : ""}`} style={pct(c.anchor.region)} onPointerDown={stop} onClick={onClick} title={c.text}>
        {pin()}
      </div>
    );
  return pin({ left: `${c.anchor.pin!.x * 100}%`, top: `${c.anchor.pin!.y * 100}%` });
}

/**
 * The comment being written, where it was made. ⌘V or a drop attaches an image, a video or a sound
 * (into Collés/ when it is added); a link stays in the text.
 */
function Composer({ draft, fps, onCancel, onSubmit }: { draft: Draft & { at: { x: number; y: number } }; fps: number; onCancel: () => void; onSubmit: (text: string, attachments: string[]) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const pasted = usePasted();
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ids = await attempt(() => pasted.upload());
    if (ids) await onSubmit(text.trim(), ids);
    setBusy(false);
  };
  const where = [
    draft.kind === "range" && draft.frameEnd !== undefined ? `${clock(draft.frame, fps)} → ${clock(draft.frameEnd, fps)}` : clock(draft.frame, fps),
    draft.kind === "pin" ? "épingle" : draft.kind === "region" ? "zone" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="pop composer" style={{ left: Math.max(8, draft.at.x), top: Math.max(8, draft.at.y) }} onPointerDown={(e) => e.stopPropagation()} onDragOver={pasted.onDragOver} onDrop={pasted.onDrop}>
      <div className="body">
        <span className="av me">P</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="c2" title={`frame ${draft.frame}`}>{where}</div>
      <textarea
        rows={3}
        autoFocus
        placeholder="Ton commentaire pour Claude…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={pasted.onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || !e.shiftKey)) {
            e.preventDefault();
            send();
          }
          if (e.key === "Escape") onCancel();
          e.stopPropagation();
        }}
      />
      <PendingStrip items={pasted.items} onRemove={pasted.remove} />
        </div>
      </div>
      <div className="foot">
        <span className="c3">⏎ pour ajouter · ⌘V une image</span>
        <div className="sp" />
        <button className="btn ghost" onClick={onCancel}>
          Annuler
        </button>
        <button className="send" disabled={!text.trim() || busy} onClick={send} title="Ajouter">
          <ArrowUp size={14} />
        </button>
      </div>
    </div>
  );
}

/** Floating toolbar: select and comment. Transport lives in the timeline header. */
function Toolbar() {
  const { ui, setUi } = useApp();
  return (
    <div className="tb">
      <button className={`t ${ui.tool === "select" ? "on" : ""}`} title="Sélection (V)" onClick={() => setUi({ tool: "select" })}>
        <MousePointer2 size={16} />
      </button>
      <button className={`t ${ui.tool === "comment" ? "on" : ""}`} title="Commentaire (C) : clic = épingle, glisser = zone, glisser sur la règle = plage" onClick={() => setUi({ tool: "comment" })}>
        <MessageCircle size={16} />
      </button>
    </div>
  );
}
