import { describe, expect, test } from "bun:test";
import { formatMemory, mergeLines, mergeMemory, parseMemory } from "./memory";

describe("memory sections", () => {
  test("a file from before the sections: its lines become consignes, the header is dropped", () => {
    const legacy = "# Mémoire de Claude\n\nCe que Claude retient de tes goûts, pour toutes les vidéos. Tu peux modifier ce fichier.\n\n- Pas de serif\n- Titres en haut\n";
    expect(parseMemory(legacy)).toEqual({ consignes: "- Pas de serif\n- Titres en haut", retenu: "" });
  });

  test("format and parse round-trip; other headings stay inside their section", () => {
    const s = { consignes: "- Pas d'emoji\n\n### Sous-titres\n- Un mot à la fois", retenu: "- Aime les coupes sèches" };
    const text = formatMemory("# Mémoire de Cézanne\n\nPour toutes tes vidéos.", s);
    expect(text).toContain("## Consignes\n\n- Pas d'emoji");
    expect(text).toContain("## Retenu par Claude\n\n- Aime les coupes sèches\n");
    expect(parseMemory(text)).toEqual(s);
    expect(parseMemory(formatMemory("# M", { consignes: "", retenu: "" }))).toEqual({ consignes: "", retenu: "" });
  });
});

describe("merging the user's edit with Claude's", () => {
  test("Claude's added and removed lines land in the text being typed", () => {
    const base = "- a\n- b";
    const mine = "- a, précisé\n- b\n- c";
    const theirs = "- a\n- d"; // Claude removed b, added d
    expect(mergeLines(base, mine, theirs)).toBe("- a, précisé\n- c\n- d");
  });

  test("no change on one side: the other side wins as is", () => {
    expect(mergeLines("x", "x", "y")).toBe("y");
    expect(mergeLines("x", "y", "x")).toBe("y");
    expect(mergeLines("", "", "- new")).toBe("- new");
    expect(mergeLines("- a", "", "- a\n- b")).toBe("- b");
  });

  test("per section", () => {
    const base = { consignes: "- a", retenu: "" };
    const mine = { consignes: "- a\n- mine", retenu: "" };
    const theirs = { consignes: "- a", retenu: "- claude" };
    expect(mergeMemory(base, mine, theirs)).toEqual({ consignes: "- a\n- mine", retenu: "- claude" });
  });
});
