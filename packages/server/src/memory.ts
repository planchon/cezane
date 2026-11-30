/**
 * Claude's memory: two Markdown files Claude edits with the `memory` tool, and that the user reads
 * and edits on the home tab (or in any editor). `Mémoire.md` at the root of a project (this
 * project: audience, people, tone, choices made) and `~/Cezane/Mémoire.md` (Cezane's memory, for
 * every video). Each has two sections, « Consignes » (the user's) and « Retenu par Claude »
 * (@cezane/core memory.ts). Both are given to Claude in the system prompt of every session.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatMemory, isEmptyMemory, type MemoryKind, type MemoryPut, type MemoryScope, type MemorySections, mergeMemory, parseMemory, SECTION_TITLES, sameMemory } from "@cezane/core";
import { CEZANE_HOME } from "@cezane/engine";

export type { MemoryScope };

export const MEMORY_FILE = "Mémoire.md";
export const globalMemoryPath = () => join(CEZANE_HOME, MEMORY_FILE);
export const memoryPath = (scope: MemoryScope, projectDir: string) => (scope === "global" ? globalMemoryPath() : join(projectDir, MEMORY_FILE));

/** Past this size the tool asks Claude to merge or drop its own lines (the memory is read at every turn). */
const LONG = 4000;

const SECTIONS_HELP = "Consignes : ce que tu as demandé, Claude ne les retire pas sans toi. Retenu par Claude : ce qu'il a déduit, il le tient à jour. Tu peux modifier ce fichier.";
const header = (scope: MemoryScope, name?: string) =>
  scope === "global" ? `# Mémoire de Cézanne\n\nPour toutes tes vidéos. ${SECTIONS_HELP}\n` : `# Mémoire${name ? ` · ${name}` : " du projet"}\n\nPour ce projet. ${SECTIONS_HELP}\n`;

export function readMemory(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export const readSections = (path: string): MemorySections => parseMemory(readMemory(path));

/** Writes the file (atomically) and returns the sections as they now read back. */
function writeSections(path: string, scope: MemoryScope, s: MemorySections, name?: string): MemorySections {
  const text = formatMemory(header(scope, name), s);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  return parseMemory(text);
}

const BULLET = /^\s*[-*]\s+/;
const bulletText = (l: string) => l.replace(BULLET, "").replace(/\s+/g, " ").trim();

/**
 * Claude's edit: adds bullets to one section (skipping ones already in the file) and removes the
 * bullets of that section that contain a `remove` text. `kind` defaults to « Retenu par Claude ».
 * `spared`: consignes that match a `remove` text but were left, since Claude asked for its own lines.
 */
export function editMemory(
  path: string,
  scope: MemoryScope,
  change: { add?: string[]; remove?: string[]; kind?: MemoryKind },
  name?: string,
): { sections: MemorySections; removed: number; spared: number; long: boolean } {
  const kind = change.kind ?? "retenu";
  const key = kind === "consigne" ? "consignes" : "retenu";
  const s = readSections(path);
  let lines = s[key] ? s[key].split("\n") : [];
  let removed = 0;
  let spared = 0;
  for (const r of change.remove ?? []) {
    const needle = r.trim();
    if (!needle) continue;
    const kept = lines.filter((l) => !(BULLET.test(l) && l.includes(needle)));
    removed += lines.length - kept.length;
    lines = kept;
    if (kind === "retenu") spared += s.consignes.split("\n").filter((l) => BULLET.test(l) && l.includes(needle)).length;
  }
  const present = new Set([...s.consignes.split("\n"), ...s.retenu.split("\n"), ...lines].filter((l) => BULLET.test(l)).map(bulletText));
  const added = [...new Set((change.add ?? []).map(bulletText).filter((a) => a && !present.has(a)))];
  if (added.length) {
    while (lines.length && !lines.at(-1)!.trim()) lines.pop();
    if (lines.length && !BULLET.test(lines.at(-1)!)) lines.push("");
    lines.push(...added.map((a) => `- ${a}`));
  }
  const next = { ...s, [key]: lines.join("\n") };
  const sections = sameMemory(next, s) ? s : writeSections(path, scope, next, name);
  return { sections, removed, spared, long: sections.retenu.length > LONG };
}

/**
 * The user's edit from the home tab. `base` is what the editor started from: if Claude changed the
 * file since, its added and removed lines are merged into the user's text instead of being lost.
 */
export function putMemory(path: string, scope: MemoryScope, put: MemoryPut, name?: string): MemorySections {
  const current = readSections(path);
  const mine = { consignes: String(put.consignes ?? ""), retenu: String(put.retenu ?? "") };
  const next = put.base && !sameMemory(put.base, current) ? mergeMemory(put.base, mine, current) : mine;
  if (!existsSync(path) && isEmptyMemory(next)) return current;
  return writeSections(path, scope, next, name);
}

/** The memory section of the system prompt (empty memories say so, so Claude knows where to write). */
export function memoryPrompt(projectDir: string): string {
  const cap = (t: string) => (t.length > 6000 ? `${t.slice(0, 6000)}\n(… cut: too long, merge it)` : t);
  const global = readSections(globalMemoryPath());
  const project = readSections(join(projectDir, MEMORY_FILE));
  // A rule saved in both files is sent once.
  const inGlobal = new Set([...global.consignes.split("\n"), ...global.retenu.split("\n")].filter((l) => BULLET.test(l)).map(bulletText));
  const dedupe = (t: string) =>
    t
      .split("\n")
      .filter((l) => !(BULLET.test(l) && inGlobal.has(bulletText(l))))
      .join("\n")
      .trim();
  const local = { consignes: dedupe(project.consignes), retenu: dedupe(project.retenu) };
  // Headings the user wrote inside a section go below the section's own level.
  const nest = (t: string) => cap(t.replace(/^(#+)(?=\s)/gm, "##$1"));
  const render = (s: MemorySections) =>
    isEmptyMemory(s)
      ? "(empty)"
      : [
          s.consignes.trim() && `### ${SECTION_TITLES.consigne} (the user's: follow them; remove or change one only when they ask)\n${nest(s.consignes)}`,
          s.retenu.trim() && `### ${SECTION_TITLES.retenu} (yours: keep it short and current)\n${nest(s.retenu)}`,
        ]
          .filter(Boolean)
          .join("\n");
  return ["Memory (kept with the `memory` tool; the user reads and edits it on Cezane's home):", "## All the user's videos (global)", render(global), "## This project", render(local)].join("\n");
}
