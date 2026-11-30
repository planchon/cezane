import { describe, expect, test } from "bun:test";
import { fontFace, fontSample, fontWeights, nearestWeight } from "./fonts";
import { TYPEFACES, type Typeface } from "./typefaces";

describe("fonts of the catalog", () => {
  test("every font resolves to a family, its title weight and a stylesheet for the picker", () => {
    for (const t of TYPEFACES as readonly Typeface[]) {
      const face = fontFace(t.id)!;
      expect(face.fontFamily.length).toBeGreaterThan(0);
      expect(fontWeights(t.id)).toContain(face.fontWeight);
      expect(face.fontWeight).toBe(t.weight);
      expect(face.fontStyle).toBe(t.italic ? "italic" : "normal");
      if (t.id !== "newsreader") expect(fontSample(t.id)!.css).toStartWith("https://fonts.googleapis.com/css2?family=");
    }
  });

  test("a weight the font does not have snaps to the nearest one; an unknown font keeps the component's", () => {
    expect(nearestWeight("anton", 900)).toBe(400);
    expect(nearestWeight("montserrat", 850)).toBe(900);
    expect(fontFace("anton", 900)!.fontWeight).toBe(400);
    expect(fontFace("comic-sans")).toBeUndefined();
    expect(fontFace(undefined)).toBeUndefined();
  });
});
