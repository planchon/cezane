import { z } from "zod";
import { applyOps, type Op } from "./ops";
import { type Analysis, type Asset, type FrameRange, type MediaClip, type Montage, type SourceSpan, SourceSpan as SourceSpanSchema, type Transcript } from "./schema";
import { mergeRanges } from "./segments";
import { clipEnd, mainTrack } from "./timeline";

/**
 * The text of a reel (the "Texte" panel) and its repeated takes.
 *
 * The text is every transcribed word of the sources of the main track, in montage order: the
 * words in the montage (with their timeline frames) and, where they were, the words that were cut
 * (with the frame where they would go back). Cutting text is `cut_range`, putting it back is
 * `insert_range`. Everything here is derived from the montage and the transcripts.
 */

type Lookup<T> = (assetId: string) => T | undefined;

/** Filler words ("euh", "um"…), with their punctuation. */
export const FILLERS = /^(euh+|heu+|hum+|hmm+|um+|uh+|uhm+|erm+|ben|bah)[.,!?…]*$/i;
const FILLER_TOKEN = /^(euh+|heu+|hum+|hmm+|um+|uh+|uhm+|erm+|ben|bah)$/;

export type TextWord = {
  text: string;
  assetId: string;
  start: number; // source seconds
  end: number;
  /** In the montage: timeline frames of the word. */
  frame?: number;
  frameEnd?: number;
  /** Cut: the frame where it goes back, and the source passage missing there. */
  at?: number;
  gap?: [number, number];
};
/** Words [from, to) said in one go. `head`: first phrase of a source, or after a change of shot. */
export type TextPhrase = { from: number; to: number; head?: "asset" | "scene" };
export type TextDoc = { words: TextWord[]; phrases: TextPhrase[]; fps: number; end: number };

export const isKept = (w: TextWord) => w.frame !== undefined;

const srcWindow = (c: MediaClip, fps: number) => [c.srcIn, c.srcIn + (c.duration / fps) * c.speed] as const;
const toFrame = (c: MediaClip, t: number, fps: number) => c.start + Math.round(((t - c.srcIn) / c.speed) * fps);
const mid = (w: { start: number; end: number }) => (w.start + w.end) / 2;

const PAUSE = 0.6; // seconds of silence that end a phrase
const MAX_PHRASE = 30; // words

/** Lowercase words without accents, punctuation or fillers ("J'ai" → ["j", "ai"]). */
export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((t) => t && !FILLER_TOKEN.test(t));
}

export function textDoc(m: Montage, transcript: Lookup<Transcript>, analysis?: Lookup<Analysis>): TextDoc {
  const fps = m.settings.fps;
  const clips = (mainTrack(m)?.clips ?? [])
    .filter((c): c is MediaClip => c.type === "media" && Boolean(transcript(c.assetId)?.words.length))
    .sort((a, b) => a.start - b.start);
  const words: TextWord[] = [];
  const cut = (assetId: string, from: number, to: number, at: number) => {
    for (const w of transcript(assetId)!.words) if (mid(w) >= from && mid(w) < to) words.push({ text: w.text, assetId, start: w.start, end: w.end, at, gap: [from, to] });
  };
  const shown = new Map<string, number>(); // how far each source has been written out
  let prev: MediaClip | undefined;
  clips.forEach((c, k) => {
    const [w0, w1] = srcWindow(c, fps);
    // What was cut before this clip: since the previous clip of the same source (forward only).
    const from = prev?.assetId === c.assetId ? srcWindow(prev, fps)[1] : (shown.get(c.assetId) ?? 0);
    if (from < w0 - 1e-3) cut(c.assetId, from, w0, c.start);
    for (const w of transcript(c.assetId)!.words) {
      if (mid(w) < w0 || mid(w) >= w1) continue;
      const frame = Math.max(c.start, toFrame(c, w.start, fps));
      words.push({ text: w.text, assetId: c.assetId, start: w.start, end: w.end, frame, frameEnd: Math.min(clipEnd(c), Math.max(frame + 1, toFrame(c, w.end, fps))) });
    }
    shown.set(c.assetId, Math.max(shown.get(c.assetId) ?? 0, w1));
    // The end of the source, after its last clip.
    const later = clips.slice(k + 1).some((x) => x.assetId === c.assetId && x.srcIn >= w1 - 1e-3);
    if (clips[k + 1]?.assetId !== c.assetId && !later) {
      cut(c.assetId, w1, Number.POSITIVE_INFINITY, clipEnd(c));
      shown.set(c.assetId, Number.POSITIVE_INFINITY);
    }
    prev = c;
  });

  // Phrases: a pause, the end of a sentence, another source or shot, or the same words said again.
  const toks = words.map((w) => tokens(w.text));
  const firstTokens = (from: number, n: number) => {
    const out: string[] = [];
    for (let i = from; i < words.length && out.length < n; i++) out.push(...toks[i]!);
    return out.slice(0, n).join(" ");
  };
  const phrases: TextPhrase[] = [];
  let cur: TextPhrase | undefined;
  let curHead = "";
  words.forEach((w, i) => {
    const p = words[i - 1];
    const asset = !p || p.assetId !== w.assetId;
    const scenes = analysis?.(w.assetId)?.scenes ?? [];
    const scene = !asset && scenes.some((t) => t > p!.end - 0.05 && t <= w.start + 0.05);
    const again = cur !== undefined && i - cur.from >= 3 && toks[i]!.length > 0 && curHead.split(" ").length >= 3 && firstTokens(i, 3) === curHead;
    const hard = !cur || asset || scene || again || w.start < p!.start || i - cur.from >= MAX_PHRASE;
    const pause = p ? w.start - p.end : 0;
    const soft = pause >= PAUSE || /[.!?…]$/.test(p?.text.trim() ?? "");
    // A short exclamation ("Salut !") goes with what follows it, unless a long pause separates them.
    const tiny = cur !== undefined && toks.slice(cur.from, i).flat().length < 3 && pause < 1.2;
    if (!hard && !(soft && !tiny)) return;
    if (cur) phrases.push({ ...cur, to: i });
    cur = { from: i, to: i, ...(asset ? { head: "asset" as const } : scene ? { head: "scene" as const } : {}) };
    curHead = firstTokens(i, 3);
  });
  if (cur) phrases.push({ ...cur, to: words.length });

  const main = mainTrack(m)?.clips ?? [];
  return { words, phrases, fps, end: main.reduce((e, c) => Math.max(e, clipEnd(c)), 0) };
}

// ───────────────────────── repeated takes (found by Claude) ─────────────────────────

export type Take = {
  from: number; // words [from, to) of the doc
  to: number;
  spans: SourceSpan[];
  kept: number; // share of its words in the montage, 0..1
};
export type TakeGroup = {
  id: string;
  note?: string; // Claude's word on the takes, for the user
  takes: Take[];
  /** open: at least two takes are in the montage; resolved: one (or none) left. */
  status: "open" | "resolved";
  dismissed: boolean;
};

/**
 * The repeated takes Claude found (`m.takes.groups`, in source seconds), placed in the text. Claude
 * decides what a repeat is: nothing here guesses it from the words.
 */
export function takeGroups(doc: TextDoc, state?: Montage["takes"]): TakeGroup[] {
  const groups: TakeGroup[] = [];
  for (const g of state?.groups ?? []) {
    const takes = g.takes.flatMap((spans) => {
      const idx = wordsIn(doc, spans);
      return idx.length ? [makeTake(doc, idx[0]!, idx.at(-1)! + 1)] : [];
    });
    if (takes.length >= 2) groups.push(group(g.id, takes, state, g.note));
  }
  return groups.sort((x, y) => x.takes[0]!.from - y.takes[0]!.from);
}

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const phraseOf = (doc: TextDoc, i: number) => doc.phrases.findIndex((p) => i >= p.from && i < p.to) + 1;

/**
 * The text as numbered phrases for Claude (P1, P2…): the source and its time where it changes,
 * "[new shot]" on a change of shot, words already cut from the montage in ~tildes~.
 */
export function phrasesText(doc: TextDoc, names: (assetId: string) => string): string {
  return doc.phrases
    .map((p, n) => {
      const w0 = doc.words[p.from]!;
      const head = p.head === "asset" ? `[${names(w0.assetId)} ${mmss(w0.start)}] ` : p.head === "scene" ? "[new shot] " : "";
      const parts: string[] = [];
      let run: string[] = [];
      let cut = false;
      const flush = () => run.length && parts.push(cut ? `~${run.join(" ")}~` : run.join(" "));
      for (const w of doc.words.slice(p.from, p.to)) {
        if (!isKept(w) !== cut && run.length) {
          flush();
          run = [];
        }
        cut = !isKept(w);
        run.push(w.text.trim());
      }
      flush();
      return `P${n + 1} ${head}${parts.join(" ")}`;
    })
    .join("\n");
}

/** Claude's groups, takes as phrase numbers or ranges ("3", "4-6"), as source passages. Throws on a bad reference. */
export function groupsFromPhrases(doc: TextDoc, groups: { takes: string[]; note?: string }[]): { note?: string; takes: SourceSpan[][] }[] {
  return groups.map((g, gi) => {
    if (g.takes.length < 2) throw new Error(`group ${gi + 1}: at least 2 takes`);
    const takes = g.takes.map((t) => {
      const m = /^\s*P?(\d+)\s*(?:[-–]\s*P?(\d+))?\s*$/i.exec(String(t));
      if (!m) throw new Error(`group ${gi + 1}: "${t}" is not a phrase number or range like "4-6"`);
      const a = Number(m[1]);
      const b = Number(m[2] ?? m[1]);
      if (a < 1 || b < a || b > doc.phrases.length) throw new Error(`group ${gi + 1}: P${a}–P${b} is outside P1–P${doc.phrases.length}`);
      return spansOf(doc, range(doc.phrases[a - 1]!.from, doc.phrases[b - 1]!.to));
    });
    return { note: g.note?.trim() || undefined, takes };
  });
}

/**
 * Sources of the main track Claude has not searched for repeated takes yet (`pending`, transcribed
 * ones only), and whether one is still being transcribed (`waiting`: search once it is done).
 */
export function takesToSearch(m: Montage, assets: Asset[]): { pending: string[]; waiting: boolean } {
  const used = new Set((mainTrack(m)?.clips ?? []).flatMap((c) => (c.type === "media" ? [c.assetId] : [])));
  const searched = new Set(m.takes?.searched ?? []);
  const pending: string[] = [];
  let waiting = false;
  for (const a of assets) {
    if (!used.has(a.id) || a.kind === "image" || a.missing) continue;
    if (a.derived.transcript) {
      if (!searched.has(a.id)) pending.push(a.id);
    } else if (a.status === "ingesting") waiting = true;
  }
  return { pending, waiting };
}

function makeTake(doc: TextDoc, from: number, to: number): Take {
  const ws = doc.words.slice(from, to);
  const spans: SourceSpan[] = [];
  for (const w of ws) {
    const s = spans.at(-1);
    if (s && s.assetId === w.assetId && w.start >= s.start) s.end = w.end;
    else spans.push({ assetId: w.assetId, start: w.start, end: w.end });
  }
  const counted = ws.filter((w) => !FILLERS.test(w.text.trim()));
  const kept = counted.length ? counted.filter(isKept).length / counted.length : 0;
  return { from, to, spans, kept };
}

function group(id: string, takes: Take[], state: Montage["takes"], note?: string): TakeGroup {
  const inMontage = takes.filter((t) => t.kept >= 0.5).length;
  return { id, note, takes, status: inMontage >= 2 ? "open" : "resolved", dismissed: Boolean(state?.dismissed.includes(id)) };
}

// ───────────────────────── editing by text ─────────────────────────

/** What the Texte panel asks: cut or put back text, keep one take per group, "not a repeat". */
export const TextActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cut"), spans: z.array(SourceSpanSchema).min(1) }),
  z.object({ action: z.literal("restore"), spans: z.array(SourceSpanSchema).min(1) }),
  z.object({ action: z.literal("keep"), choices: z.array(z.object({ group: z.string(), take: z.number().int().min(0) })).min(1) }),
  z.object({ action: z.literal("keep_last") }),
  z.object({ action: z.literal("dismiss"), groups: z.array(z.string()).min(1) }),
]);
export type TextAction = z.infer<typeof TextActionSchema>;

/** Doc words (indexes) inside the given source passages. */
export function wordsIn(doc: TextDoc, spans: SourceSpan[]): number[] {
  return doc.words.flatMap((w, i) => (spans.some((s) => s.assetId === w.assetId && mid(w) >= s.start && mid(w) <= s.end) ? [i] : []));
}

/** Source passages of some doc words (consecutive words of one source make one passage). */
export function spansOf(doc: TextDoc, idx: number[]): SourceSpan[] {
  const out: SourceSpan[] = [];
  let last = -2;
  for (const i of [...idx].sort((a, b) => a - b)) {
    const w = doc.words[i]!;
    const s = out.at(-1);
    if (s && i === last + 1 && s.assetId === w.assetId && w.start >= s.start) s.end = w.end;
    else out.push({ assetId: w.assetId, start: w.start, end: w.end });
    last = i;
  }
  return out;
}

/**
 * Timeline ranges that remove these words, one per run of consecutive selected words (whisper
 * often gives the first words after a silence the same instant, so runs, not single words): from
 * just before the run to just before the next word that stays (or the end of the montage). The
 * pause before stays, the one after goes (up to 2.5 s: a longer gap is something else, left as it is).
 */
export function cutRanges(doc: TextDoc, idx: Iterable<number>): FrameRange[] {
  const sel = new Set(idx);
  const pad = Math.round(doc.fps * 0.1);
  const kept = doc.words.flatMap((w, i) => (isKept(w) ? [{ w, i }] : [])).sort((a, b) => a.w.frame! - b.w.frame! || a.i - b.i);
  const ranges: FrameRange[] = [];
  for (let k = 0; k < kept.length; k++) {
    if (!sel.has(kept[k]!.i)) continue;
    let j = k;
    while (j + 1 < kept.length && sel.has(kept[j + 1]!.i)) j++;
    const first = kept[k]!.w.frame!;
    const last = Math.max(...kept.slice(k, j + 1).map((x) => x.w.frameEnd!));
    const prev = kept[k - 1]?.w;
    const next = kept[j + 1]?.w;
    const s = Math.min(first, Math.max(prev?.frameEnd ?? 0, first - pad));
    const until = next ? next.frame! : doc.end; // the end of the montage counts as the next word
    const e = until - last <= 2.5 * doc.fps ? (next ? Math.max(last, until - pad) : until) : Math.min(doc.end, last + pad);
    ranges.push({ start: s, end: Math.max(e, s + 1) });
    k = j;
  }
  return mergeRanges(ranges);
}

const cutOps = (doc: TextDoc, idx: Iterable<number>): Op[] =>
  cutRanges(doc, idx)
    .sort((a, b) => b.start - a.start)
    .map((r) => ({ op: "cut_range" as const, start: r.start, end: r.end }));

/**
 * Ops that put cut words back: one `insert_range` per run of cut words of the same gap, the
 * latest first so that each insertion leaves the earlier frames valid. A run that reaches the edge
 * of its gap (no other cut word in between, less than a second) takes the pause up to the edge
 * too, so that the source plays on as it was.
 */
export function restoreOps(doc: TextDoc, idx: Iterable<number>): Op[] {
  const sel = [...new Set(idx)].filter((i) => !isKept(doc.words[i]!)).sort((a, b) => a - b);
  const runs: number[][] = [];
  for (const i of sel) {
    const r = runs.at(-1);
    const p = r && doc.words[r.at(-1)!]!;
    const w = doc.words[i]!;
    if (r && p && i === r.at(-1)! + 1 && p.at === w.at && p.gap?.[0] === w.gap?.[0]) r.push(i);
    else runs.push([i]);
  }
  const pad = 0.12;
  const snap = 1; // seconds: the pause up to the edge of the gap comes back with the words
  const sameGap = (i: number, g: [number, number]) => {
    const w = doc.words[i];
    return Boolean(w && !isKept(w) && w.gap?.[0] === g[0]);
  };
  return runs
    .map((r) => {
      const a = doc.words[r[0]!]!;
      const b = doc.words[r.at(-1)!]!;
      const [g0, g1] = a.gap!;
      let srcIn = Math.max(g0, a.start - pad);
      if (!sameGap(r[0]! - 1, a.gap!) && a.start - g0 <= snap) srcIn = g0;
      let srcOut = Math.min(g1, b.end + pad);
      if (!sameGap(r.at(-1)! + 1, a.gap!) && g1 - b.end <= snap) srcOut = g1;
      return { op: "insert_range" as const, at: a.at!, assetId: a.assetId, srcIn: +srcIn.toFixed(3), srcOut: +srcOut.toFixed(3), order: r[0]! };
    })
    .sort((x, y) => y.at - x.at || y.order - x.order)
    .map(({ order: _, ...op }) => op);
}

/**
 * Ops of a text action on the montage, computed on its current state. Keeping a take puts it back
 * if it was cut, then cuts the other takes of its group.
 */
export function textOps(m: Montage, transcript: Lookup<Transcript>, analysis: Lookup<Analysis> | undefined, a: TextAction): { ops: Op[]; summary: string } {
  const doc = textDoc(m, transcript, analysis);
  if (a.action === "cut") {
    const idx = wordsIn(doc, a.spans).filter((i) => isKept(doc.words[i]!));
    return { ops: cutOps(doc, idx), summary: `texte coupé (${idx.length} mots)` };
  }
  if (a.action === "restore") {
    const idx = wordsIn(doc, a.spans).filter((i) => !isKept(doc.words[i]!));
    return { ops: restoreOps(doc, idx), summary: `texte remis (${idx.length} mots)` };
  }
  if (a.action === "dismiss") return { ops: [{ op: "dismiss_takes", ids: a.groups }], summary: "pas des prises en double" };

  const groups = takeGroups(doc, m.takes);
  const choices =
    a.action === "keep_last"
      ? groups.filter((g) => g.status === "open" && !g.dismissed).map((g) => ({ group: g.id, take: g.takes.length - 1 }))
      : a.choices;
  if (!choices.length) return { ops: [], summary: "" };
  // 1. The chosen takes come back (where they were cut).
  const back = choices.flatMap((c) => {
    const t = groups.find((g) => g.id === c.group)?.takes[c.take];
    return t && t.kept < 0.5 ? range(t.from, t.to) : []; // a take in the montage stays as it is (its cut fillers stay cut)
  });
  const ops: Op[] = restoreOps(doc, back);
  const after = ops.length ? applyOps(m, ops).montage : m;
  // 2. The other takes go (found again in the new state: the frames moved).
  const doc2 = ops.length ? textDoc(after, transcript, analysis) : doc;
  const groups2 = ops.length ? takeGroups(doc2, after.takes) : groups;
  const drop = choices.flatMap((c) => {
    const g = groups2.find((x) => x.id === c.group);
    return g ? g.takes.flatMap((t, k) => (k === c.take ? [] : range(t.from, t.to))) : [];
  });
  ops.push(...cutOps(doc2, drop.filter((i) => isKept(doc2.words[i]!))));
  const n = choices.length;
  return { ops, summary: n === 1 ? "prise choisie" : `${n} prises choisies` };
}

const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);

/** Short text of some words, for Claude and the UI. */
export function wordsText(doc: TextDoc, from: number, to: number, max = 80): string {
  const s = doc.words
    .slice(from, to)
    .map((w) => w.text.trim())
    .join(" ");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The repeated takes, as compact text for Claude (takes as phrase ranges, as in `phrasesText`). */
export function takesText(doc: TextDoc, groups: TakeGroup[]): string {
  const shown = groups.filter((g) => !g.dismissed);
  if (!shown.length) return "No repeated takes.";
  const ref = (t: Take) => {
    const a = phraseOf(doc, t.from);
    const b = phraseOf(doc, t.to - 1);
    return a === b ? `P${a}` : `P${a}-${b}`;
  };
  const lines = [`${shown.length} group(s) of repeated takes. The user picks which take to keep in the Texte panel: never cut a take yourself.`];
  for (const g of shown) {
    const takes = g.takes.map((t) => `${ref(t)}${t.kept >= 0.5 ? "" : " (cut)"}`).join(", ");
    lines.push(`${g.status}: ${takes}${g.note ? ` — ${g.note}` : ""} "${wordsText(doc, g.takes.at(-1)!.from, g.takes.at(-1)!.to, 50)}"`);
  }
  return lines.join("\n");
}
