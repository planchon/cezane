import type { Asset } from "@cezane/core";
import { Pause, Play } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { assetMedia, cacheUrl } from "../api";
import { useApp } from "../store";

/** Where a clip of the modal is playing (asset, seconds), for the word under it in the Texte panel. */
export const sourceClock = (() => {
  let now = { assetId: "", t: -1 };
  const subs = new Set<() => void>();
  return {
    get: () => now,
    set(assetId: string, t: number) {
      now = { assetId, t };
      subs.forEach((s) => s());
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
})();

/** A passage of a rush: [from, to] seconds of the source, and what is said. */
export type SourceClip = {
  label: string;
  assetId: string;
  from: number;
  to: number;
  text: string;
  status: string; // "dans le montage", "coupée"…
  action?: { label: string; onClick: () => void; disabled?: boolean };
};

/**
 * Passages of the rushes side by side, outside the montage: the takes of a repeated line, or a cut
 * passage. The stage only ever shows the montage; a source is heard here, and chosen here.
 * Space plays/pauses the clip in focus, ←/→ change it, Esc closes.
 */
export function SourceModal({ title, quote, note, clips, focus = 0, footer, onClose }: { title: string; quote?: string; note?: string; clips: SourceClip[]; focus?: number; footer?: ReactNode; onClose: () => void }) {
  const { state } = useApp();
  const [on, setOn] = useState(Math.min(focus, clips.length - 1));
  const [playing, setPlaying] = useState<number>();
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const asset = (id: string) => state?.project.assets.find((a) => a.id === id);

  const play = (k: number) => {
    setOn(k);
    videos.current.forEach((v, i) => i !== k && v?.pause());
    const v = videos.current[k];
    const c = clips[k];
    if (!v || !c) return;
    if (v.currentTime < c.from || v.currentTime >= c.to - 0.05) v.currentTime = c.from;
    v.play().catch(() => {});
  };
  const toggle = (k: number) => {
    const v = videos.current[k];
    if (v && !v.paused && k === on) v.pause();
    else play(k);
  };

  // The clip in focus plays at once.
  useEffect(() => {
    const k = on;
    const v = videos.current[k];
    const c = clips[k];
    if (!v || !c) return;
    const start = () => play(k);
    if (v.readyState >= 1) start();
    else v.addEventListener("loadedmetadata", start, { once: true });
    return () => v.removeEventListener("loadedmetadata", start);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keys go to the modal, not to the montage behind it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select") || e.metaKey || e.ctrlKey) return;
      if (e.key === "Escape") onClose();
      else if (e.key === " ") toggle(on);
      else if (e.key === "ArrowRight" && on < clips.length - 1) play(on + 1);
      else if (e.key === "ArrowLeft" && on > 0) play(on - 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  });

  useEffect(() => () => sourceClock.set("", -1), []);

  return (
    <div className="dlg-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dlg pop src-dlg" role="dialog" aria-modal="true" aria-label={title}>
        <div className="src-head">
          <div className="t13 s">{title}</div>
          {quote && <div className="src-quote">« {quote} »</div>}
          {note && <div className="tk-note">{note}</div>}
        </div>
        <div className="src-row scroll">
          {clips.map((c, k) => (
            <ClipCard
              key={k}
              c={c}
              asset={asset(c.assetId)}
              on={k === on}
              playing={playing === k}
              video={(v) => (videos.current[k] = v)}
              onToggle={() => toggle(k)}
              onTime={(t) => {
                if (k === on) sourceClock.set(c.assetId, t);
              }}
              onPlaying={(p) => setPlaying((x) => (p ? k : x === k ? undefined : x))}
            />
          ))}
        </div>
        <div className="dlg-acts">
          {footer}
          <button className="btn" onClick={onClose}>
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
}

function ClipCard({ c, asset, on, playing, video, onToggle, onTime, onPlaying }: { c: SourceClip; asset?: Asset; on: boolean; playing: boolean; video: (v: HTMLVideoElement | null) => void; onToggle: () => void; onTime: (t: number) => void; onPlaying: (p: boolean) => void }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  // The proxy has no sound (the rush's sound is its WAV): the WAV plays along, held on the video's time.
  const sound = useRef<HTMLAudioElement | null>(null);
  const [t, setT] = useState(c.from);
  // The clip stops at the end of its passage.
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    let raf = 0;
    const align = () => {
      const a = sound.current;
      if (a && Math.abs(a.currentTime - v.currentTime) > 0.08) a.currentTime = v.currentTime;
    };
    const tick = () => {
      setT(v.currentTime);
      onTime(v.currentTime);
      align();
      if (v.currentTime >= c.to) v.pause();
      if (!v.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      onPlaying(true);
      const a = sound.current;
      if (a) {
        a.currentTime = v.currentTime;
        a.play().catch(() => {});
      }
      tick();
    };
    const onPause = () => {
      onPlaying(false);
      sound.current?.pause();
      cancelAnimationFrame(raf);
    };
    const first = () => (v.currentTime = c.from);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("seeked", align);
    if (v.readyState >= 1) first();
    else v.addEventListener("loadedmetadata", first, { once: true });
    return () => {
      cancelAnimationFrame(raf);
      sound.current?.pause();
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("seeked", align);
      v.removeEventListener("loadedmetadata", first);
    };
  }, [c.from, c.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const w = asset?.width ?? 9;
  const h = asset?.height ?? 16;
  const len = Math.max(0, c.to - c.from);
  const at = Math.min(len, Math.max(0, t - c.from));
  return (
    <div className={`src-card ${on ? "on" : ""}`}>
      <div className="src-frame" style={{ aspectRatio: `${w} / ${h}` }} onClick={onToggle}>
        {asset && (
          <video
            ref={(v) => {
              ref.current = v;
              video(v);
            }}
            src={assetMedia(asset)}
            muted
            playsInline
            preload="auto"
          />
        )}
        {asset?.derived.audio && <audio ref={sound} src={cacheUrl(asset.hash, asset.derived.audio)} preload="auto" />}
        <span className="src-play">{playing ? <Pause size={14} /> : <Play size={14} />}</span>
        <span className="src-time">
          {at.toFixed(1)} / {len.toFixed(1)} s
        </span>
      </div>
      <div className="src-label">
        <b>{c.label}</b>
        <span className="c2">{c.status}</span>
      </div>
      <div className="src-text">{c.text}</div>
      {c.action && (
        <button className="btn pri" disabled={c.action.disabled} onClick={c.action.onClick}>
          {c.action.label}
        </button>
      )}
    </div>
  );
}
