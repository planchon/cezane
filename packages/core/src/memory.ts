/**
 * Claude's memory, shared by the server (the `memory` tool, the system prompt) and the app (the
 * editor on the home tab). A memory file has two sections:
 * - « Consignes »: what the user asked for (written in the app, or dictated to Claude). Claude
 *   follows them and never removes one unless the user asks.
 * - « Retenu par Claude »: what Claude inferred by itself. It merges and cleans these lines.
 * Pure text functions only: the files are read and written by the server.
 */

export type MemoryScope = "project" | "global";
export type MemoryKind = "consigne" | "retenu";
export type MemorySections = { consignes: string; retenu: string };

/** GET /api/memory[?project=id]; PUT takes the sections and the ones the editor started from. */
export type MemoryView = MemorySections & { scope: MemoryScope; projectId?: string; path: string };
export type MemoryPut = MemorySections & { base?: MemorySections };

export const SECTION_TITLES: Record<MemoryKind, string> = { consigne: "Consignes", retenu: "Retenu par Claude" };

const heading = (l: string): MemoryKind | undefined => {
  const m = /^##\s+(.+?)\s*$/.exec(l);
  const t = m?.[1]?.toLowerCase();
  return t === "consignes" ? "consigne" : t === "retenu par claude" ? "retenu" : undefined;
};

/** Lines of the file's own header (title and intro), before the sections. */
const isHeader = (l: string) => /^#\s/.test(l) || /^(Ce que Claude retient|Pour toutes tes vidéos|Pour ce projet)/.test(l.trim());

const tidy = (lines: string[]) => lines.join("\n").replace(/^\s*\n/, "").trimEnd();

/**
 * The two sections of a memory file. Lines before the sections (a file written before they
 * existed, or by hand) count as consignes: nothing the user may have dictated gets cleaned away.
 */
export function parseMemory(text: string): MemorySections {
  const out: Record<MemoryKind, string[]> = { consigne: [], retenu: [] };
  let at: MemoryKind | "head" = "head";
  for (const l of text.replace(/\r\n/g, "\n").split("\n")) {
    const h = heading(l);
    if (h) at = h;
    else if (at === "head") {
      if (!isHeader(l)) out.consigne.push(l);
    } else out[at].push(l);
  }
  return { consignes: tidy(out.consigne), retenu: tidy(out.retenu) };
}

export function formatMemory(header: string, s: MemorySections): string {
  const block = (kind: MemoryKind, body: string) => `## ${SECTION_TITLES[kind]}\n${body.trim() ? `\n${body.trim()}\n` : ""}`;
  return `${header.trimEnd()}\n\n${block("consigne", s.consignes)}\n${block("retenu", s.retenu)}`;
}

export const sectionOf = (s: MemorySections, kind: MemoryKind) => (kind === "consigne" ? s.consignes : s.retenu);
export const isEmptyMemory = (s: MemorySections) => !s.consignes.trim() && !s.retenu.trim();

/**
 * Three-way merge of one text, line by line, for edits made at the same time (the user in the
 * editor, Claude with its tool). Claude only adds and removes lines, so: what `theirs` removed
 * from `base` is removed from `mine`, what it added is appended to `mine`.
 */
export function mergeLines(base: string, mine: string, theirs: string): string {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const key = (l: string) => l.trim();
  const split = (t: string) => (t ? t.split("\n") : []);
  const b = new Set(split(base).map(key));
  const t = new Set(split(theirs).map(key));
  const m = new Set(split(mine).map(key));
  const kept = split(mine).filter((l) => !key(l) || !b.has(key(l)) || t.has(key(l)));
  const added = split(theirs).filter((l) => key(l) && !b.has(key(l)) && !m.has(key(l)));
  const body = kept.join("\n");
  if (!added.length) return body;
  return body.trimEnd() ? `${body.trimEnd()}\n${added.join("\n")}` : added.join("\n");
}

export const mergeMemory = (base: MemorySections, mine: MemorySections, theirs: MemorySections): MemorySections => ({
  consignes: mergeLines(base.consignes, mine.consignes, theirs.consignes),
  retenu: mergeLines(base.retenu, mine.retenu, theirs.retenu),
});

export const sameMemory = (a: MemorySections, b: MemorySections) => a.consignes === b.consignes && a.retenu === b.retenu;
