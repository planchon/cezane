import { describe, expect, test } from "bun:test";
import { applyOps, emptyMontage } from "./ops";
import type { MediaClip, Montage } from "./schema";

/** A 10 s shot on the main track, a song under it from 10 s into the song, and a later sting. */
function reel(): Montage {
  return applyOps(emptyMontage("Test"), [
    { op: "add_clip", track: "t_main", clip: { type: "media", assetId: "voice", start: 0, duration: 300, srcIn: 0 } },
    { op: "add_clip", track: "t_music", clip: { type: "media", assetId: "song", start: 0, duration: 300, srcIn: 10, fadeOut: 15 } },
    { op: "add_clip", track: "t_music", clip: { type: "media", assetId: "sting", start: 200, duration: 30, srcIn: 0 } },
  ]).montage;
}

const clips = (m: Montage, track: string) =>
  m.tracks.find((t) => t.id === track)!.clips.map((c) => {
    const { start, duration, srcIn, fadeOut } = c as MediaClip;
    return { start, duration, srcIn, fadeOut };
  });

describe("cutting time under music", () => {
  test("the song keeps playing across a cut: one clip, same srcIn, its end comes sooner", () => {
    const m = applyOps(reel(), [{ op: "cut_range", start: 100, end: 130 }]).montage;
    // The shot is cut: the passage is skipped.
    expect(clips(m, "t_main")).toEqual([
      { start: 0, duration: 100, srcIn: 0, fadeOut: 0 },
      { start: 100, duration: 170, srcIn: 130 / 30, fadeOut: 0 },
    ]);
    // The song is not: no jump, its fade-out kept; the later sting moves with the cut.
    expect(clips(m, "t_music")).toEqual([
      { start: 0, duration: 270, srcIn: 10, fadeOut: 15 },
      { start: 170, duration: 30, srcIn: 0, fadeOut: 0 },
    ]);
  });

  test("a song starting inside the cut starts at the cut, from its own start", () => {
    const m = applyOps(reel(), [{ op: "cut_range", start: 190, end: 210 }]).montage;
    expect(clips(m, "t_music")[1]).toEqual({ start: 190, duration: 20, srcIn: 0, fadeOut: 0 });
  });

  test("putting text back lengthens the song instead of opening a hole in it", () => {
    const cut = applyOps(reel(), [{ op: "cut_range", start: 100, end: 130 }]).montage;
    const back = applyOps(cut, [{ op: "insert_range", at: 100, assetId: "voice", srcIn: 100 / 30, srcOut: 130 / 30 }]).montage;
    expect(clips(back, "t_music")[0]).toEqual({ start: 0, duration: 300, srcIn: 10, fadeOut: 15 });
    expect(clips(back, "t_main").map((c) => c.start)).toEqual([0, 100, 130]);
  });
});
