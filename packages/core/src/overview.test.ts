import { describe, expect, test } from "bun:test";
import { applyOps, emptyMontage } from "./ops";
import { overview } from "./overview";
import { type Asset, Project } from "./schema";

const asset = (id: string, name: string): Asset =>
  ({ id, kind: "video", name, hash: id, file: `Rushes/${name}.mov`, duration: 10, width: 1080, height: 1920, fps: 30, hasAudio: true, provenance: { type: "import", path: "/x" }, derived: {}, status: "ready", createdAt: "2026-11-30T00:00:00Z" }) as Asset;

const project = (n: number) => Project.parse({ name: "P", createdAt: "2026-11-30T00:00:00Z", assets: Array.from({ length: n }, (_, i) => asset(`a_${i}`, `rush ${i}`)), montages: [] });

describe("overview", () => {
  test("an empty montage lists the assets to start from (the first ones, then a count)", () => {
    const text = overview(project(25), emptyMontage("M"), undefined, 0);
    expect(text).toContain('- a_0 "rush 0" video');
    expect(text).toContain("- (5 more: `assets`)");
  });

  test("a montage lists only its assets, the others as a count; long graphic props are cut, short ones whole", () => {
    const m0 = emptyMontage("M");
    const ops = [
      { op: "add_track", kind: "video", role: "main", name: "Main" },
      { op: "add_clip", track: "Main", clip: { type: "media", assetId: "a_1", start: 0, duration: 30 } },
      { op: "add_track", kind: "overlay", role: "graphics", name: "Gfx" },
      { op: "add_clip", track: "Gfx", clip: { type: "graphic", component: "Title", start: 0, duration: 30, props: { text: "court" } } },
      { op: "add_clip", track: "Gfx", clip: { type: "graphic", component: "Title", start: 30, duration: 30, props: { text: "y".repeat(400) } } },
    ];
    const { montage } = applyOps(m0, ops as never, { assetIds: new Set(["a_0", "a_1", "a_2"]) });
    const text = overview(project(3), montage, undefined, 1);
    expect(text).toContain("Assets in the montage:\n- a_1");
    expect(text).not.toContain('"rush 0"');
    expect(text).toContain("Other assets in the project: 2 (`assets` lists them).");
    expect(text).toContain('{"text":"court"}');
    expect(text).toContain("… (cut: `clips` gives all)");
  });
});
