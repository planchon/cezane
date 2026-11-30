import { describe, expect, test } from "bun:test";
import type { SubjectTrack } from "./api";
import { applyOps, emptyMontage } from "./ops";
import { overview } from "./overview";
import { type Asset, type GraphicClip, type Montage, Project } from "./schema";
import { segmentDescriptor, stableStringify } from "./segments";
import { behindPlacement } from "./subject";

const asset: Asset = {
  id: "a_1",
  kind: "video",
  name: "selfie",
  hash: "h1",
  file: "Rushes/selfie.mov",
  duration: 10,
  width: 1080,
  height: 1920,
  fps: 30,
  hasAudio: true,
  provenance: { type: "import", path: "/x" },
  derived: {},
  status: "ready",
  tags: [],
  createdAt: "2026-11-30T00:00:00Z",
};

/** A selfie (the 2911 rush): hair top at 17%, face 34%–59% of the height, i.e. a close-up. */
const row = (t: number, hairTop: number) => [t, 0, 0.15, 1, 0.85, 0.6, 0.3, 0.34, 0.45, 0.25, hairTop];
const track = (hairTop: number): SubjectTrack => ({ fps: 10, frames: Array.from({ length: 30 }, (_, i) => row(i / 10, hairTop)) });

function montage(extra: object[] = []): Montage {
  const ops = [
    { op: "add_clip", track: "Main", clip: { type: "media", assetId: "a_1", start: 0, duration: 90 } },
    { op: "add_clip", track: "Graphics", clip: { type: "graphic", component: "BigText", start: 10, duration: 40, props: { text: "BUT 1" }, behind: true } },
    ...extra,
  ];
  return applyOps(emptyMontage("M"), ops as never, { assetIds: new Set(["a_1"]) }).montage;
}
const gfx = (m: Montage) => m.tracks.flatMap((t) => t.clips).find((c): c is GraphicClip => c.type === "graphic")!;

describe("text behind the person", () => {
  test("a close-up still takes text behind; only a head touching the top leaves no room to place it", () => {
    const m = montage();
    const close = behindPlacement(m, gfx(m), () => ({ track: track(0.17), width: 1080, height: 1920 }))!;
    expect(close.closeUp).toBe(true);
    expect(close.usable).toBe(true);
    expect(close.headTop).toBeCloseTo(0.17, 2);
    const high = behindPlacement(m, gfx(m), () => ({ track: track(0.05), width: 1080, height: 1920 }))!;
    expect(high.usable).toBe(false);
    expect(behindPlacement(m, gfx(m), () => undefined)).toBeUndefined();
  });

  test("overview tells Claude where the head is under each behind graphic", () => {
    const m = montage();
    const p = Project.parse({ name: "P", createdAt: "2026-11-30T00:00:00Z", assets: [asset], montages: [] });
    const located = overview(p, m, undefined, 1, (g) => behindPlacement(m, g, () => ({ track: track(0.17), width: 1080, height: 1920 })));
    expect(located).toContain("BigText 10-50 behind (hair top 17%, face 34%–59% of the height, close-up: the head hides much of the text)");
    expect(overview(p, m, undefined, 1)).toContain("BigText 10-50 behind (person not located yet)");
  });
});

describe("fonts", () => {
  const ctx = { assetHash: (id: string) => id, componentVersion: () => "v", renderVersion: "r" };
  const key = (m: Montage, start: number, end: number) => stableStringify(segmentDescriptor(m, { start, end }, ctx));

  test("the reel's title font only changes the segments of text graphics without their own font", () => {
    const m = montage([{ op: "add_clip", track: "Graphics", clip: { type: "graphic", component: "Title", start: 60, duration: 20, props: { text: "x", font: "bebas" } } }]);
    const withFont = applyOps(m, [{ op: "set_settings", set: { font: "anton" } }] as never).montage;
    expect(key(withFont, 0, 10)).toBe(key(m, 0, 10)); // footage only
    expect(key(withFont, 10, 50)).not.toBe(key(m, 10, 50)); // BigText takes the reel's font
    expect(key(withFont, 60, 80)).toBe(key(m, 60, 80)); // the Title has its own
  });

  test("set_settings changes only what it gives (a 16:9 reel stays 16:9)", () => {
    const wide = applyOps(montage(), [{ op: "set_settings", set: { width: 1920, height: 1080 } }] as never).montage;
    const m = applyOps(wide, [{ op: "set_settings", set: { font: "anton" } }, { op: "set_settings", set: { grade: { lut: "film" } } }] as never).montage;
    expect(m.settings).toMatchObject({ width: 1920, height: 1080, fps: 30, font: "anton", grade: { lut: "film" } });
  });

  test("set_settings font: null removes the reel's title font", () => {
    const m = applyOps(montage(), [{ op: "set_settings", set: { font: "anton" } }] as never).montage;
    expect(m.settings.font).toBe("anton");
    const off = applyOps(m, [{ op: "set_settings", set: { font: null } }] as never).montage;
    expect(off.settings.font).toBeUndefined();
    expect("font" in off.settings).toBe(false);
  });
});
