/**
 * Words the transcription misheard ("aile" for "reel"), corrected at the source: the project keeps
 * the corrections per rush (`asset.wordFixes`) and everything that reads the transcript gets them,
 * so captions made again from it keep the right words.
 */
import type { Op } from "./ops";
import type { Montage, Transcript, WordFix } from "./schema";
import { isKept, type TextDoc, tokens } from "./text";

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** The transcript with the project's corrections. */
export function applyWordFixes(t: Transcript, fixes: WordFix[] | undefined): Transcript {
  if (!fixes?.length) return t;
  return {
    ...t,
    words: t.words.map((w) => {
      const f = fixes.find((x) => same(x.at, w.start) && x.was === w.text);
      return f ? { ...w, text: f.text } : w;
    }),
  };
}

/**
 * The project's corrections of a rush after new ones: a word corrected again keeps what the
 * transcription said (`was`); a word put back as it was loses its correction.
 */
export function mergeWordFixes(old: WordFix[] | undefined, add: WordFix[]): WordFix[] {
  const out = [...(old ?? [])];
  for (const f of add) {
    const i = out.findIndex((x) => same(x.at, f.at));
    const was = i >= 0 ? out[i]!.was : f.was;
    const next = { at: f.at, was, text: f.text };
    if (i >= 0) out.splice(i, 1);
    if (next.text !== was) out.push(next);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The new text keeps the punctuation around the old word, and its capital ("Aile," → "Reel,"). */
export function fixedText(was: string, text: string): string {
  const lead = was.match(/^[^\p{L}\p{N}]*/u)![0];
  const trail = was.match(/[^\p{L}\p{N}]*$/u)![0];
  let core = text.trim();
  const upper = /^\p{Lu}/u.test(was.slice(lead.length));
  if (upper && core) core = core[0]!.toUpperCase() + core.slice(1);
  return `${/^[^\p{L}\p{N}]/u.test(core) ? "" : lead}${core}${/[^\p{L}\p{N}]$/u.test(core) ? "" : trail}`;
}

export type WordFixMatch = { assetId: string; fix: WordFix; frame?: number; frameEnd?: number };

/**
 * Where `find` is said in the reel's text (one word, or several in a row), and what each word
 * becomes. `replace` has as many words as `find`, or one word for a single one. `frames` keeps the
 * matches said in that range of the montage.
 */
export function findWordFixes(doc: TextDoc, find: string, replace: string, frames?: [number, number]): WordFixMatch[] {
  const want = tokens(find);
  const into = replace.trim().split(/\s+/);
  if (!want.length) throw new Error(`nothing to find in "${find}"`);
  if (want.length > 1 && into.length !== want.length) throw new Error(`"${find}" → "${replace}": give as many words as found, or fix word by word`);
  const out: WordFixMatch[] = [];
  const ws = doc.words;
  for (let i = 0; i + want.length <= ws.length; i++) {
    const run = ws.slice(i, i + want.length);
    if (run.some((w, k) => tokens(w.text).join(" ") !== want[k])) continue;
    if (frames && !run.every((w) => isKept(w) && w.frame! >= frames[0] && w.frame! < frames[1])) continue;
    run.forEach((w, k) => out.push({ assetId: w.assetId, fix: { at: w.start, was: w.text, text: fixedText(w.text, want.length > 1 ? into[k]! : replace) }, frame: w.frame, frameEnd: w.frameEnd }));
  }
  return out;
}

/** The captions of the montage with these words fixed in place (the words said at those frames). */
export function captionFixOps(m: Montage, matches: WordFixMatch[]): Op[] {
  const ops: Op[] = [];
  for (const t of m.tracks)
    for (const c of t.clips) {
      if (c.type !== "captions") continue;
      let changed = false;
      const words = c.words.map((w) => {
        const at = c.start + w.start;
        const hit = matches.find((x) => x.frame !== undefined && Math.abs(x.frame - at) <= 2 && tokens(w.text).join(" ") === tokens(x.fix.was).join(" "));
        if (!hit) return w;
        changed = true;
        return { ...w, text: fixedText(w.text, hit.fix.text) };
      });
      if (changed) ops.push({ op: "update_clip", id: c.id, set: { words } });
    }
  return ops;
}
