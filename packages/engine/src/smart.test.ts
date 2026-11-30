import { describe, expect, test } from "bun:test";
import { applyOps, emptyMontage, type Op, type Transcript } from "@cezane/core";
import { captionsOps } from "./smart";

const transcript: Transcript = {
  language: "fr",
  words: ["Salut", "c'est", "mon", "premier", "reel"].map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.3 })),
};
const lookup = () => transcript;

function withCaptions(look: object) {
  const ops = [
    { op: "add_clip", track: "Main", clip: { type: "media", assetId: "a_1", start: 0, duration: 90 } },
    { op: "add_clip", track: "Captions", clip: { type: "captions", start: 0, duration: 90, words: [{ text: "x", start: 0, end: 5 }], ...look } },
  ];
  return applyOps(emptyMontage("M"), ops as Op[], { assetIds: new Set(["a_1"]) }).montage;
}
const added = (ops: Op[]) => ops.find((o): o is Extract<Op, { op: "add_clip" }> => o.op === "add_clip")!.clip as Record<string, unknown>;

describe("captionsOps", () => {
  test("redone captions keep the look the user set (style, position, y, color, font) unless given", () => {
    const m = withCaptions({ style: "native", position: "top", y: 0.4, font: "montserrat" });
    const same = added(captionsOps(m, lookup).ops);
    expect(same).toMatchObject({ style: "native", position: "top", y: 0.4, font: "montserrat" });
    const box = added(captionsOps(m, lookup, { style: "box", color: "#111111" }).ops);
    expect(box).toMatchObject({ style: "box", color: "#111111", position: "top", font: "montserrat" });
  });

  test("first captions: the defaults", () => {
    const m = applyOps(emptyMontage("M"), [{ op: "add_clip", track: "Main", clip: { type: "media", assetId: "a_1", start: 0, duration: 90 } }] as Op[], { assetIds: new Set(["a_1"]) }).montage;
    expect(added(captionsOps(m, lookup).ops)).toMatchObject({ style: "clean", position: "bottom" });
  });
});
