import { describe, expect, test } from "bun:test";
import { blendCube, changedPassages, cutoutNeeds, cutoutPassages, needTimeAt, pieceCovering } from "./preview";
import type { Montage } from "./schema";
import type { SegmentContext } from "./segments";

/** A 2×2×2 LUT that inverts colors (red changes fastest). */
const invert = `TITLE "inv"\nLUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${1 - r} ${1 - g} ${1 - b}`))).join("\n")}\n`;
const rows = (cube: string) => cube.split("\n").filter((l) => /^[\d.]+ [\d.]+ [\d.]+$/.test(l)).map((l) => l.split(" ").map(Number));

describe("blendCube", () => {
  test("full intensity keeps the LUT, zero gives the identity, half is the midpoint", () => {
    expect(blendCube(invert, 1)).toBe(invert);
    expect(rows(blendCube(invert, 0))).toEqual([0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => [r, g, b]))));
    expect(rows(blendCube(invert, 0.5)).every((row) => row.every((v) => v === 0.5))).toBe(true);
  });
  test("header lines stay as they are", () => {
    expect(blendCube(invert, 0.3).split("\n").slice(0, 2)).toEqual(['TITLE "inv"', "LUT_3D_SIZE 2"]);
  });
});

const montage = (): Montage => ({
  id: "m",
  name: "M",
  settings: { width: 1080, height: 1920, fps: 30, background: "#000" },
  audio: { targetLufs: -14, voice: "none", duck: "bed", duckDb: -12 },
  tracks: [
    {
      id: "t_main",
      kind: "video",
      name: "Main",
      role: "main",
      muted: false,
      hidden: false,
      clips: [{ id: "c1", type: "media", assetId: "a1", start: 0, duration: 300, srcIn: 10, speed: 1, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, fit: "cover", focus: { x: 0.5, y: 0.5 }, cutout: false, opacity: 1 }],
    },
    {
      id: "t_gs",
      kind: "video",
      name: "Détourage",
      muted: false,
      hidden: false,
      clips: [{ id: "c2", type: "media", assetId: "a1", start: 60, duration: 69, srcIn: 42.5, speed: 1, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, fit: "cover", focus: { x: 0.5, y: 0.5 }, cutout: true, opacity: 1 }],
    },
    { id: "t_gfx", kind: "overlay", name: "Graphics", role: "graphics", muted: false, hidden: false, clips: [{ id: "g1", type: "graphic", component: "Title", start: 150, duration: 30, props: {}, behind: true }] },
  ],
});

describe("cutout passages", () => {
  test("a cutout clip and the main clip under a behind graphic, in source seconds", () => {
    const needs = cutoutNeeds(montage());
    expect(needs.map((n) => [n.clipId, n.assetId, +n.start.toFixed(3), +n.end.toFixed(3)])).toEqual([
      ["c2", "a1", 42.5, 44.8],
      ["g1", "a1", 15, 16],
    ]);
    expect(needTimeAt(needs[0]!, 90, 30)).toBeCloseTo(43.5);
  });
  test("widened to the grid and merged when they touch, capped by the duration", () => {
    expect(cutoutPassages([{ start: 42.5, end: 44.8 }, { start: 15, end: 16 }, { start: 45.5, end: 47 }])).toEqual([
      { start: 14, end: 16 },
      { start: 42, end: 48 },
    ]);
    expect(cutoutPassages([{ start: 149, end: 150.6 }], 150.6)).toEqual([{ start: 148, end: 150.6 }]);
  });
  test("a piece covers a window when it contains it; full resolution first", () => {
    const pieces = [
      { start: 42, end: 46, file: "p", res: "proxy" as const },
      { start: 40, end: 50, file: "f", res: "full" as const },
    ];
    expect(pieceCovering(pieces, 42.5, 44.8)?.file).toBe("f");
    expect(pieceCovering(pieces, 42.5, 44.8, "proxy")?.file).toBe("p");
    expect(pieceCovering(pieces, 39, 41)).toBeUndefined();
  });
});

describe("changedPassages", () => {
  const ctx: SegmentContext = { assetHash: (id) => `h_${id}`, componentVersion: () => "1", renderVersion: "r" };
  test("a shift in time is not a change; a new title is", () => {
    const before = montage();
    const shifted = montage();
    // Two seconds cut at the start: everything after moves, nothing else changes.
    const main = shifted.tracks[0]!.clips[0]!;
    if (main.type === "media") Object.assign(main, { srcIn: 12, duration: 240 });
    for (const t of shifted.tracks.slice(1)) for (const c of t.clips) c.start -= 60;
    const changedAtCut = changedPassages(before, shifted, ctx);
    expect(changedAtCut.every((r) => r.start < 150)).toBe(true);

    const titled = montage();
    titled.tracks[2]!.clips.push({ id: "g2", type: "graphic", component: "Title", start: 240, duration: 30, props: { text: "Nouveau" } });
    // Passages are segments (5 s at most, cut on the shots): the title at f240 marks f150-300.
    expect(changedPassages(before, titled, ctx)).toEqual([{ start: 150, end: 300 }]);
  });
});
