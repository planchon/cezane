/**
 * What the user changed on a reel since Claude's last message, for `overview`: Claude keeps one
 * conversation per editing session, and a message only brings the request and where it points.
 */

/** A revision of the montage, as the server journals it. */
export type JournalEntry = { rev: number; author: "claude" | "user"; summary: string[]; reason?: string };

/**
 * What the user changed since Claude's last message (revisions after `since` made by the user: the
 * Texte tab, ⌘Z, an undone session, files added…), most recent last.
 */
export function userChangesSince(journal: JournalEntry[], since: number, max = 15): string[] {
  const mine = journal.filter((r) => r.rev > since && r.author === "user");
  const lines = mine.map((r) => `- rev ${r.rev}: ${r.reason ?? r.summary.slice(0, 3).join("; ")}${r.summary.length > 3 && !r.reason ? ` (+${r.summary.length - 3})` : ""}`);
  return lines.length > max ? [`- (${lines.length - max} earlier changes)`, ...lines.slice(-max)] : lines;
}
