import { describe, expect, test } from "bun:test";
import { userChangesSince } from "./context";

describe("what the user changed since Claude's last message", () => {
  test("only the user's revisions after it, with the reason when there is one, the last ones when many", () => {
    const journal = [
      { rev: 4, author: "claude" as const, summary: ["edit"] },
      { rev: 5, author: "user" as const, summary: ["cut_range 10-40"], reason: "texte coupé : « euh »" },
      { rev: 6, author: "claude" as const, summary: ["edit"] },
      { rev: 7, author: "user" as const, summary: ["undo of revision 6"] },
    ];
    expect(userChangesSince(journal, 4)).toEqual(["- rev 5: texte coupé : « euh »", "- rev 7: undo of revision 6"]);
    expect(userChangesSince(journal, 7)).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => ({ rev: i + 1, author: "user" as const, summary: [`s${i + 1}`] }));
    const lines = userChangesSince(many, 0, 5);
    expect(lines[0]).toBe("- (15 earlier changes)");
    expect(lines.at(-1)).toBe("- rev 20: s20");
  });
});
