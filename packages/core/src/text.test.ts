import { describe, expect, test } from "bun:test";
import { applyOps, emptyMontage } from "./ops";
import type { Montage, Transcript, Word } from "./schema";
import { groupsFromPhrases, isKept, phrasesText, takeGroups, takesToSearch, textDoc, textOps, wordsIn } from "./text";
import { mainTrack } from "./timeline";

/** Words of `lines`, each said at 0.3 s per word, the given pause after each line. */
function speech(lines: [string, number][]): { words: Word[]; duration: number } {
  const words: Word[] = [];
  let t = 0.5;
  for (const [line, pause] of lines) {
    for (const w of line.split(" ")) {
      words.push({ text: w, start: +t.toFixed(3), end: +(t + 0.25).toFixed(3) });
      t += 0.3;
    }
    t += pause;
  }
  return { words, duration: +(t + 0.5).toFixed(3) };
}

function reel(sources: Record<string, { words: Word[]; duration: number }>): { m: Montage; tr: (id: string) => Transcript | undefined } {
  let m = emptyMontage("Test");
  let at = 0;
  const ops = Object.entries(sources).map(([id, s]) => {
    const duration = Math.round(s.duration * 30);
    const op = { op: "add_clip" as const, track: "t_main", clip: { type: "media" as const, assetId: id, start: at, duration, srcIn: 0 } };
    at += duration;
    return op;
  });
  m = applyOps(m, ops).montage;
  return { m, tr: (id) => (sources[id] ? { language: "fr", words: sources[id]!.words } : undefined) };
}

const keptText = (m: Montage, tr: (id: string) => Transcript | undefined) =>
  textDoc(m, tr)
    .words.filter(isKept)
    .map((w) => w.text)
    .join(" ");

const INTRO = "Salut ! Aujourd'hui je vais vous montrer comment je monte un reel.";
const takes3 = speech([
  ["Salut, aujourd'hui je vais vous montrer comment je…", 1.5],
  [INTRO, 1.5],
  [INTRO, 0.8],
  ["Le secret, c'est le premier plan.", 0.8],
  ["Ensuite on coupe les silences.", 0.5],
]);

describe("text of a reel", () => {
  test("every word of the source, in the montage", () => {
    const { m, tr } = reel({ a: takes3 });
    const doc = textDoc(m, tr);
    expect(doc.words.length).toBe(takes3.words.length);
    expect(doc.words.every(isKept)).toBe(true);
    expect(doc.phrases.length).toBe(5);
    expect(doc.phrases[0]!.head).toBe("asset");
  });

  test("cut text stays in the doc, cut, and comes back", () => {
    const { m, tr } = reel({ a: takes3 });
    const doc = textDoc(m, tr);
    const secret = doc.phrases[3]!;
    const spans = [{ assetId: "a", start: doc.words[secret.from]!.start, end: doc.words[secret.to - 1]!.end }];
    const cut = textOps(m, tr, undefined, { action: "cut", spans });
    const m2 = applyOps(m, cut.ops).montage;
    const doc2 = textDoc(m2, tr);
    expect(doc2.words.length).toBe(doc.words.length);
    expect(keptText(m2, tr)).not.toContain("secret");
    expect(wordsIn(doc2, spans).every((i) => !isKept(doc2.words[i]!))).toBe(true);
    const back = textOps(m2, tr, undefined, { action: "restore", spans });
    const m3 = applyOps(m2, back.ops).montage;
    expect(keptText(m3, tr)).toBe(keptText(m, tr));
    // The cut and the restore are the same length within a few frames (padding).
    const len = (x: Montage) => mainTrack(x)!.clips.reduce((n, c) => n + c.duration, 0);
    expect(Math.abs(len(m3) - len(m))).toBeLessThan(10);
  });
});

/** Claude's answer to the takes pass: groups of phrase ranges. */
const withGroups = (m: Montage, tr: (id: string) => Transcript | undefined, groups: string[][], notes: string[] = []) =>
  applyOps(m, [{ op: "set_takes", groups: groupsFromPhrases(textDoc(m, tr), groups.map((takes, k) => ({ takes, note: notes[k] }))), searched: ["a"] }]).montage;

describe("repeated takes (Claude's groups)", () => {
  test("the numbered text Claude reads", () => {
    const { m, tr } = reel({ a: takes3 });
    const cut = textOps(m, tr, undefined, { action: "cut", spans: [{ assetId: "a", start: 0, end: 1.3 }] });
    const lines = phrasesText(textDoc(applyOps(m, cut.ops).montage, tr), () => "IMG_0412").split("\n");
    expect(lines.length).toBe(5);
    expect(lines[0]).toStartWith("P1 [IMG_0412 0:00] ~Salut, aujourd'hui je~ vais");
    expect(lines[3]).toBe("P4 Le secret, c'est le premier plan.");
  });

  test("phrase ranges become groups that follow the cuts", () => {
    const { m, tr } = reel({ a: takes3 });
    const m2 = withGroups(m, tr, [["1", "2", "P3"]], ["la 1 s'arrête au milieu"]);
    expect(m2.takes!.searched).toEqual(["a"]);
    const g = takeGroups(textDoc(m2, tr), m2.takes)[0]!;
    expect(g.takes.length).toBe(3);
    expect(g.status).toBe("open");
    expect(g.note).toBe("la 1 s'arrête au milieu");
    // The same group after a cut elsewhere: same takes, same id.
    const m3 = applyOps(m2, textOps(m2, tr, undefined, { action: "cut", spans: [{ assetId: "a", start: 20, end: 99 }] }).ops).montage;
    const g3 = takeGroups(textDoc(m3, tr), m3.takes)[0]!;
    expect(g3.id).toBe(g.id);
    expect(g3.takes.map((t) => [t.from, t.to])).toEqual(g.takes.map((t) => [t.from, t.to]));
  });

  test("bad phrase references are refused", () => {
    const { m, tr } = reel({ a: takes3 });
    const doc = textDoc(m, tr);
    expect(() => groupsFromPhrases(doc, [{ takes: ["1", "9"] }])).toThrow("outside P1–P5");
    expect(() => groupsFromPhrases(doc, [{ takes: ["1"] }])).toThrow("at least 2");
    expect(() => groupsFromPhrases(doc, [{ takes: ["1", "deux"] }])).toThrow("not a phrase");
    expect(groupsFromPhrases(doc, [{ takes: ["1-2", "3"] }])[0]!.takes.length).toBe(2);
  });

  test("keep the last takes everywhere, then change my mind", () => {
    const { m: base, tr } = reel({ a: takes3 });
    const m = withGroups(base, tr, [["1", "2", "3"]]);
    const m2 = applyOps(m, textOps(m, tr, undefined, { action: "keep_last" }).ops).montage;
    expect(keptText(m2, tr)).toBe(`${INTRO} Le secret, c'est le premier plan. Ensuite on coupe les silences.`);
    const g = takeGroups(textDoc(m2, tr), m2.takes)[0]!;
    expect(g.status).toBe("resolved");
    // Keep the second take instead: it comes back, the third goes.
    const m3 = applyOps(m2, textOps(m2, tr, undefined, { action: "keep", choices: [{ group: g.id, take: 1 }] }).ops).montage;
    expect(keptText(m3, tr)).toBe(keptText(m2, tr));
    const g3 = takeGroups(textDoc(m3, tr), m3.takes).find((x) => x.id === g.id)!;
    expect(g3.takes.map((t) => t.kept >= 0.5)).toEqual([false, true, false]);
  });

  test("not a repeat", () => {
    const { m: base, tr } = reel({ a: takes3 });
    const m = withGroups(base, tr, [["1", "2", "3"]]);
    const g = takeGroups(textDoc(m, tr), m.takes)[0]!;
    const m2 = applyOps(m, textOps(m, tr, undefined, { action: "dismiss", groups: [g.id] }).ops).montage;
    expect(takeGroups(textDoc(m2, tr), m2.takes)[0]!.dismissed).toBe(true);
    expect(textOps(m2, tr, undefined, { action: "keep_last" }).ops).toEqual([]);
  });

  test("which rushes Claude still has to read", () => {
    const { m, tr: _ } = reel({ a: takes3, b: takes3 });
    const asset = (id: string, transcript: boolean) => ({ id, kind: "video", derived: transcript ? { transcript: "t.json" } : {}, status: transcript ? "ready" : "ingesting" }) as never;
    expect(takesToSearch(m, [asset("a", true), asset("b", false)])).toEqual({ pending: ["a"], waiting: true });
    const m2 = applyOps(m, [{ op: "set_takes", groups: [], searched: ["a"] }]).montage;
    expect(takesToSearch(m2, [asset("a", true), asset("b", true)])).toEqual({ pending: ["b"], waiting: false });
  });
});

describe("insert_range", () => {
  test("opens the time on every track", () => {
    const { m: base } = reel({ a: takes3 });
    const m = applyOps(base, [
      { op: "cut_range", start: 60, end: 120 },
      { op: "add_clip", track: "t_broll", clip: { type: "media", assetId: "a", start: 30, duration: 60, srcIn: 10 } },
      { op: "add_clip", track: "t_caps", clip: { type: "captions", start: 0, duration: 300, words: [{ text: "a", start: 10, end: 20 }, { text: "b", start: 70, end: 80 }] } },
    ]).montage;
    const out = applyOps(m, [{ op: "insert_range", at: 60, assetId: "a", srcIn: 2, srcOut: 4 }]).montage;
    const main = mainTrack(out)!.clips;
    expect(main.map((c) => [c.start, c.duration])).toEqual([
      [0, 60],
      [60, 60],
      [120, main[2]!.duration],
    ]);
    const broll = out.tracks.find((t) => t.id === "t_broll")!.clips;
    expect(broll.map((c) => [c.start, c.duration])).toEqual([
      [30, 30],
      [120, 30],
    ]);
    const caps = out.tracks.find((t) => t.id === "t_caps")!.clips[0]!;
    expect(caps.duration).toBe(360);
    expect(caps.type === "captions" && caps.words.map((w) => w.start)).toEqual([10, 130]);
  });
});

describe("whisper timings", () => {
  test("words squashed on one instant are cut with their take, no fragment left", () => {
    // Whisper gives the first words after a silence the same instant.
    const s = speech([[INTRO, 1.4], [INTRO, 0.8], ["Le secret, c'est le premier plan.", 0.5]]);
    // As whisper does: the first words of a phrase on one instant, the next one right after.
    for (const k of [0, 12]) {
      const t = s.words[k + 2]!.start;
      for (const d of [0, 1, 2]) s.words[k + d] = { ...s.words[k + d]!, start: t, end: t + 0.05 };
    }
    const { m, tr } = reel({ a: s });
    const m1 = withGroups(m, tr, [["1", "2"]]);
    const m2 = applyOps(m1, textOps(m1, tr, undefined, { action: "keep_last" }).ops).montage;
    expect(keptText(m2, tr)).toBe(`${INTRO} Le secret, c'est le premier plan.`);
    expect(mainTrack(m2)!.clips.every((c) => c.duration > 10)).toBe(true);
  });
});

describe("cuts at the end", () => {
  test("cutting the last words takes the silent tail with them", () => {
    const s = speech([["Et pour finir, on exporte en vertical.", 0.8], ["Et pour finir, on exporte en vertical, et c'est tout.", 1.8]]);
    const { m: base, tr } = reel({ a: s });
    const m = withGroups(base, tr, [["1", "2"]]);
    const g = takeGroups(textDoc(m, tr), m.takes)[0]!;
    const m2 = applyOps(m, textOps(m, tr, undefined, { action: "keep", choices: [{ group: g.id, take: 0 }] }).ops).montage;
    const doc = textDoc(m2, tr);
    const lastWord = doc.words.filter(isKept).at(-1)!;
    expect(doc.end - lastWord.frameEnd!).toBeLessThan(30); // the 0.8 s pause before the cut take stays, not the 1.8 s tail
  });
});
