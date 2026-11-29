import {
  type Analysis,
  type Asset,
  isKept,
  mainTrack,
  type Montage,
  spansOf,
  takeGroups,
  takesToSearch,
  type Take,
  type TakeGroup,
  type TextAction,
  type TextDoc,
  textDoc,
  type Transcript,
  wordsText,
} from "@cezane/core";
import { Check, Loader2, Play, RefreshCw, RotateCcw, Scissors } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { activeProject, get, post } from "../api";
import { sourceClock } from "../montage/SourcePreview";
import { useApp } from "../store";
import { attempt } from "../ui/toast";

// ───────────────────────── sources ─────────────────────────

type Sources = { t: Map<string, Transcript>; a: Map<string, Analysis>; loading: boolean; missing: number };
const cache = new Map<string, Promise<[Transcript | null, Analysis | null]>>();

/** Transcripts and analyses of the main track's sources, fetched once per file. */
function useSources(montage: Montage | undefined, assets: Asset[] | undefined): Sources {
  const used = useMemo(() => {
    const ids = new Set<string>();
    for (const c of (montage && mainTrack(montage)?.clips) || []) if (c.type === "media") ids.add(c.assetId);
    return [...ids].flatMap((id) => assets?.find((a) => a.id === id) ?? []);
  }, [montage, assets]);
  const ready = used.filter((a) => a.derived.transcript);
  const missing = used.filter((a) => !a.derived.transcript && a.kind !== "image" && a.hasAudio && a.status === "ingesting").length;
  const key = ready.map((a) => `${a.id}:${a.hash}`).join(",");
  const [data, setData] = useState<{ key: string; t: Map<string, Transcript>; a: Map<string, Analysis> }>({ key: "", t: new Map(), a: new Map() });
  useEffect(() => {
    let alive = true;
    const pid = activeProject() ?? "";
    Promise.all(
      ready.map((a) => {
        const k = `${pid}:${a.id}:${a.hash}`;
        if (!cache.has(k)) {
          const p = Promise.all([get<Transcript | null>(`/api/transcript/${a.id}`), get<Analysis | null>(`/api/analysis/${a.id}`)]);
          p.catch(() => cache.delete(k));
          cache.set(k, p);
        }
        return cache.get(k)!.then((r) => [a.id, r] as const);
      }),
    )
      .then((rows) => {
        if (!alive) return;
        const t = new Map<string, Transcript>();
        const an = new Map<string, Analysis>();
        for (const [id, [tr, a]] of rows) {
          if (tr) t.set(id, tr);
          if (a) an.set(id, a);
        }
        setData({ key, t, a: an });
      })
      .catch(() => alive && setData({ key, t: new Map(), a: new Map() }));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { t: data.t, a: data.a, loading: data.key !== key, missing };
}

// ───────────────────────── panel ─────────────────────────

type Mark = { g: TakeGroup; k: number };
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/**
 * The text of the reel: every word of its rushes in montage order, cut words struck through.
 * Click a word to hear the rush there; select text and press ⌫ to cut it from the montage (every
 * track), or « Remettre » to put cut text back. Repeated takes are listed on top: pick the one to keep.
 */
export function TextPanel() {
  const { state, setUi } = useApp();
  const montage = state?.montage;
  const assets = state?.project.assets;
  const src = useSources(montage, assets);
  const doc = useMemo(() => (montage ? textDoc(montage, (id) => src.t.get(id), (id) => src.a.get(id)) : undefined), [montage, src.t, src.a]);
  const groups = useMemo(() => (doc && montage ? takeGroups(doc, montage.takes).filter((g) => !g.dismissed) : []), [doc, montage?.takes]);
  const [sel, setSel] = useState<[number, number]>();
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // Claude's repeated-takes pass leaves the text editable; any other session on this reel locks it.
  const searching = Boolean(state?.claude.running && state.claude.takes && state.claude.montageId === montage?.id);
  const claudeHere = Boolean(state?.claude.running && state.claude.montageId === montage?.id && !state.claude.takes);
  const locked = busy || claudeHere;
  const last = state?.versions.at(-1);
  const stale = state && montage && (!last || last.revision < state.revision);

  const selIdx = sel ? Array.from({ length: sel[1] - sel[0] }, (_, k) => sel[0] + k) : [];
  const selKept = doc ? selIdx.filter((i) => isKept(doc.words[i]!)).length : 0;
  const selCut = selIdx.length - selKept;

  const clear = () => {
    setSel(undefined);
    window.getSelection()?.removeAllRanges();
  };
  const act = async (a: TextAction, ok?: string) => {
    if (locked) return;
    setBusy(true);
    await attempt(() => post("/api/text", a), ok);
    setBusy(false);
    clear();
  };
  const play = (from: number, to?: number) => {
    const w = doc?.words[from];
    if (!w) return;
    const end = to !== undefined ? doc!.words.slice(from, to).filter((x) => x.assetId === w.assetId).at(-1)?.end : undefined;
    setUi({ preview: { assetId: w.assetId, from: Math.max(0, w.start - 0.15), to: end !== undefined ? end + 0.25 : undefined, n: Date.now() } });
  };
  const show = (i: number) => body.current?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  const cutSel = () => doc && sel && selKept && act({ action: "cut", spans: spansOf(doc, selIdx) }, "Texte coupé");
  const restoreSel = () => doc && sel && selCut && act({ action: "restore", spans: spansOf(doc, selIdx) }, "Texte remis");

  // The selection, from the words under the native text selection; a plain click plays the rush.
  const wordAt = (n: Node | null): number | undefined => {
    const el = (n instanceof Element ? n : n?.parentElement)?.closest("[data-i]");
    return el && body.current?.contains(el) ? Number(el.getAttribute("data-i")) : undefined;
  };
  const onMouseUp = () => {
    const s = window.getSelection();
    if (!s) return;
    if (s.isCollapsed) {
      const i = wordAt(s.anchorNode);
      setSel(undefined);
      if (i !== undefined) play(i);
      return;
    }
    const a = wordAt(s.anchorNode);
    const b = wordAt(s.focusNode);
    if (a !== undefined && b !== undefined) setSel([Math.min(a, b), Math.max(a, b) + 1]);
  };

  // ⌫ cuts the selection, Esc drops it, ⌘Z undoes the last change.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      // Only while the text is still selected on screen (not after a click elsewhere in the app).
      const live = () => {
        const s = window.getSelection();
        return Boolean(s && !s.isCollapsed && body.current?.contains(s.anchorNode));
      };
      if ((e.key === "Backspace" || e.key === "Delete") && sel && live()) {
        e.preventDefault();
        void cutSel();
      } else if (e.key === "Escape" && sel) clear();
      else if (e.key.toLowerCase() === "z" && e.metaKey && !e.shiftKey && !locked) {
        e.preventDefault();
        void attempt(() => post("/api/undo"), "Annulé");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // The word the rush player is on.
  useEffect(() => {
    let lastEl: Element | null | undefined;
    const update = () => {
      const { assetId, t } = sourceClock.get();
      const i = doc && t >= 0 ? doc.words.findIndex((w) => w.assetId === assetId && t >= w.start && t < w.end + 0.05) : -1;
      const el = i >= 0 ? body.current?.querySelector(`[data-i="${i}"]`) : null;
      if (el === lastEl) return;
      lastEl?.classList.remove("now");
      el?.classList.add("now");
      el?.scrollIntoView({ block: "nearest" });
      lastEl = el;
    };
    update();
    const off = sourceClock.subscribe(update);
    return () => {
      off();
      lastEl?.classList.remove("now");
    };
  }, [doc]);

  // Which take each phrase belongs to.
  const marks = useMemo(() => {
    const out = new Map<number, Mark>();
    if (!doc) return out;
    for (const g of groups)
      g.takes.forEach((t, k) => {
        doc.phrases.forEach((p, n) => {
          if (p.from >= t.from && p.from < t.to && !out.has(n)) out.set(n, { g, k });
        });
      });
    return out;
  }, [doc, groups]);

  const name = (id: string) => assets?.find((a) => a.id === id)?.name ?? id;
  const open = groups.filter((g) => g.status === "open");
  const toSearch = montage && assets ? takesToSearch(montage, assets) : { pending: [], waiting: false };
  const searchAgain = () => attempt(() => post("/api/takes/search"), "Claude cherche les prises en double");

  if (!doc || !montage) return <div className="rp-body" />;
  const empty = !doc.words.length;

  return (
    <>
      <div className="rp-body scroll tx">
        {claudeHere && <div className="tx-note">Claude travaille sur ce reel : le texte se modifie à nouveau quand il a fini.</div>}
        {!claudeHere && stale && !empty && <div className="tx-note">Le montage a changé depuis {last ? `V${last.n}` : "le dernier rendu"} : clique sur « Rendre » pour voir la vidéo.</div>}

        {!empty && (groups.length > 0 || searching || toSearch.pending.length > 0 || toSearch.waiting || montage.takes) && (
          <div className="tk-list">
            <div className="sh">
              Prises en double
              <span className="r">
                {groups.length > 0 && (open.length ? `${open.length} à choisir` : "choisies")}
                {!searching && (
                  <button className="ib" disabled={Boolean(state?.claude.running)} onClick={() => void searchAgain()} title="Demander à Claude de chercher à nouveau les prises en double">
                    <RefreshCw size={12} />
                  </button>
                )}
              </span>
            </div>
            {searching ? (
              <div className="tk-status">
                <Loader2 size={12} className="spin" />
                Claude lit le texte et cherche les prises en double…
              </div>
            ) : toSearch.waiting ? (
              <div className="tk-status">Claude cherchera les prises en double quand la transcription sera finie.</div>
            ) : toSearch.pending.length > 0 ? (
              <div className="tk-status">Claude va chercher les prises en double…</div>
            ) : (
              !groups.length && <div className="tk-status">Claude n'a pas trouvé de prise en double.</div>
            )}
            {groups.map((g, n) => (
              <TakeCard
                key={`${g.id}:${g.status}`}
                g={g}
                n={n + 1}
                doc={doc}
                locked={locked}
                onPlay={(t) => {
                  play(t.from, t.to);
                  show(t.from);
                }}
                act={act}
              />
            ))}
            {open.length > 1 && (
              <div className="tk-all">
                <button className="btn block" disabled={locked} onClick={() => act({ action: "keep_last" }, "Dernières prises gardées")} title="Dans chaque groupe, garder la dernière prise et couper les autres">
                  Garder les dernières partout
                </button>
              </div>
            )}
          </div>
        )}

        {empty ? (
          <div className="empty" style={{ paddingTop: 12 }}>
            {src.loading
              ? "Chargement du texte…"
              : src.missing
                ? "Transcription en cours : le texte apparaît dès qu'elle est finie."
                : "Pas de texte : ajoute au montage un rush où l'on parle (il est transcrit à l'import)."}
          </div>
        ) : (
          <div className="tx-body" ref={body} onMouseUp={onMouseUp}>
            {doc.phrases.map((p, n) => {
              const m = marks.get(n);
              const before = marks.get(n - 1);
              const first = m && (before?.g !== m.g || before.k !== m.k);
              const w0 = doc.words[p.from]!;
              return (
                <div key={n} className={m ? `tx-take ${m.g.status}` : undefined}>
                  {p.head && (
                    <div className="tx-head">
                      {p.head === "asset" ? <b className="ell">{name(w0.assetId)}</b> : <span>Changement de plan</span>}
                      <span className="c3">{mmss(w0.start)}</span>
                    </div>
                  )}
                  {m && first && (
                    <button className="tx-tl" onClick={() => play(m.g.takes[m.k]!.from, m.g.takes[m.k]!.to)} title="Écouter cette prise">
                      Prise {m.k + 1}/{m.g.takes.length}
                      {m.g.takes[m.k]!.kept >= 0.5 && m.g.status === "resolved" && <Check size={10} />}
                    </button>
                  )}
                  <p className="tx-p">
                    {doc.words.slice(p.from, p.to).map((w, k) => {
                      const i = p.from + k;
                      const on = sel && i >= sel[0] && i < sel[1];
                      return (
                        <span key={i} data-i={i} className={`w${isKept(w) ? "" : " cut"}${on ? " sel" : ""}`}>
                          {`${w.text.trim()} `}
                        </span>
                      );
                    })}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="rp-foot tx-foot">
        {sel ? (
          <>
            <span className="c2">
              {selIdx.length} mot{selIdx.length > 1 ? "s" : ""}
            </span>
            <div className="sp" />
            <button className="btn ghost" onClick={() => play(sel[0], sel[1])} title="Écouter le passage">
              <Play size={12} />
            </button>
            {selCut > 0 && (
              <button className="btn" disabled={locked} onClick={() => void restoreSel()} title="Remettre ce texte dans le montage">
                <RotateCcw size={12} />
                Remettre
              </button>
            )}
            {selKept > 0 && (
              <button className="btn pri" disabled={locked} onClick={() => void cutSel()} title="Couper ce texte du montage, sur toutes les pistes (⌫)">
                <Scissors size={12} />
                Couper
              </button>
            )}
          </>
        ) : (
          <span className="c2">Clic sur un mot : écouter le rush. Sélectionne du texte puis ⌫ pour le couper. ⌘Z annule.</span>
        )}
      </div>
    </>
  );
}

/** A group of repeated takes: hear each one, keep one (the others are cut), or say it is not a repeat. */
function TakeCard({ g, n, doc, locked, onPlay, act }: { g: TakeGroup; n: number; doc: TextDoc; locked: boolean; onPlay: (t: Take) => void; act: (a: TextAction, ok?: string) => Promise<void> }) {
  const keptAt = g.takes.map((t) => t.kept >= 0.5);
  const [choice, setChoice] = useState(g.status === "open" ? g.takes.length - 1 : Math.max(0, keptAt.lastIndexOf(true)));
  const lastTake = g.takes.at(-1)!;
  const chosenIn = keptAt[choice] && g.status === "resolved";
  return (
    <div className={`tk ${g.status}`}>
      <div className="tk-q">
        <span className="tk-n">{n}</span>
        <span>« {wordsText(doc, lastTake.from, lastTake.to, 90)} »</span>
      </div>
      {g.note && <div className="tk-note">{g.note}</div>}
      <div className="tk-row">
        {g.takes.map((t, k) => (
          <button
            key={k}
            className={`tk-chip ${k === choice ? "on" : ""} ${keptAt[k] ? "" : "cut"}`}
            onClick={() => {
              setChoice(k);
              onPlay(t);
            }}
            title={`Écouter la prise ${k + 1}${keptAt[k] ? "" : " (coupée)"}`}
          >
            <Play size={10} />
            {k + 1}
          </button>
        ))}
      </div>
      <div className="tk-row">
        {chosenIn ? (
          <span className="c2 tk-done">
            <Check size={12} />
            Prise {choice + 1} gardée
          </span>
        ) : (
          <button className="btn pri" disabled={locked} onClick={() => act({ action: "keep", choices: [{ group: g.id, take: choice }] }, `Prise ${choice + 1} gardée`)}>
            Garder la prise {choice + 1}
          </button>
        )}
        {g.status === "open" && (
          <button className="btn ghost" disabled={locked} onClick={() => act({ action: "dismiss", groups: [g.id] })} title="Ce ne sont pas des prises du même plan">
            Pas un doublon
          </button>
        )}
      </div>
    </div>
  );
}
