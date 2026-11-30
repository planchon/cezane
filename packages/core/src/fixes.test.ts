import { describe, expect, test } from "bun:test";
import { applyWordFixes, captionFixOps, findWordFixes, fixedText, mergeWordFixes } from "./fixes";
import { applyOps, emptyMontage } from "./ops";
import type { Transcript } from "./schema";
import { textDoc } from "./text";

const transcript: Transcript = {
  language: "fr",
  words: [
    { text: "Salut,", start: 0, end: 0.4 },
    { text: "mon", start: 0.5, end: 0.7 },
    { text: "premier", start: 0.7, end: 1 },
    { text: "aile,", start: 1, end: 1.3 },
    { text: "un", start: 2, end: 2.2 },
    { text: "Aile", start: 2.2, end: 2.6 },
  ],
};

describe("words the transcription misheard", () => {
  test("the new word keeps the punctuation and the capital of the old one", () => {
    expect(fixedText("aile,", "reel")).toBe("reel,");
    expect(fixedText("Aile", "reel")).toBe("Reel");
    expect(fixedText("aile,", "reel !")).toBe("reel !");
  });

  test("a word corrected again keeps what the transcription said; put back, it loses its correction", () => {
    let fixes = mergeWordFixes(undefined, [{ at: 1, was: "aile,", text: "reel," }]);
    fixes = mergeWordFixes(fixes, [{ at: 1, was: "reel,", text: "réel," }]);
    expect(fixes).toEqual([{ at: 1, was: "aile,", text: "réel," }]);
    expect(applyWordFixes(transcript, fixes).words[3]!.text).toBe("réel,");
    expect(mergeWordFixes(fixes, [{ at: 1, was: "réel,", text: "aile," }])).toEqual([]);
  });

  test("found in the reel's text, in a range of frames or not, then fixed in the captions in place", () => {
    const tr = (id: string) => (id === "a_1" ? transcript : undefined);
    const ops = [
      { op: "add_track", kind: "video", role: "main", name: "Main" },
      { op: "add_clip", track: "Main", clip: { type: "media", assetId: "a_1", start: 0, duration: 90 } },
      { op: "add_track", kind: "overlay", role: "captions", name: "Captions" },
      { op: "add_clip", track: "Captions", clip: { type: "captions", start: 0, duration: 90, words: transcript.words.map((w) => ({ text: w.text, start: Math.round(w.start * 30), end: Math.round(w.end * 30) })) } },
    ];
    const m = applyOps(emptyMontage("M"), ops as never, { assetIds: new Set(["a_1"]) }).montage;
    const doc = textDoc(m, tr);
    expect(findWordFixes(doc, "aile", "reel").map((x) => x.fix)).toEqual([
      { at: 1, was: "aile,", text: "reel," },
      { at: 2.2, was: "Aile", text: "Reel" },
    ]);
    const early = findWordFixes(doc, "aile", "reel", [0, 45]);
    expect(early.map((x) => x.frame)).toEqual([30]);
    expect(findWordFixes(doc, "premier aile", "premier reel").map((x) => x.fix.text)).toEqual(["premier", "reel,"]);
    expect(() => findWordFixes(doc, "premier aile", "reel")).toThrow(/as many words/);
    const [op] = captionFixOps(m, early) as unknown as { set: { words: { text: string }[] } }[];
    expect(op!.set.words.map((w) => w.text)).toEqual(["Salut,", "mon", "premier", "reel,", "un", "Aile"]);
  });
});
