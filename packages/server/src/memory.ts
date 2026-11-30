/**
 * Claude's memory: two Markdown files it edits with the `memory` tool, and that the user can open
 * and change too. `Mémoire.md` at the root of a project (this project: audience, people, tone,
 * choices made) and `~/Cezane/Mémoire.md` (the user's taste, for every video). Both are given to
 * Claude in the system prompt of every session.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CEZANE_HOME } from "@cezane/engine";

export type MemoryScope = "project" | "global";

export const MEMORY_FILE = "Mémoire.md";
export const globalMemoryPath = () => join(CEZANE_HOME, MEMORY_FILE);
export const memoryPath = (scope: MemoryScope, projectDir: string) => (scope === "global" ? globalMemoryPath() : join(projectDir, MEMORY_FILE));

/** Past this size the tool asks Claude to merge or drop lines (the memory is read at every turn). */
const LONG = 4000;

const header = (scope: MemoryScope, name?: string) =>
  scope === "global"
    ? "# Mémoire de Claude\n\nCe que Claude retient de tes goûts, pour toutes les vidéos. Tu peux modifier ce fichier.\n"
    : `# Mémoire de Claude${name ? ` · ${name}` : ""}\n\nCe que Claude retient sur ce projet. Tu peux modifier ce fichier.\n`;

export function readMemory(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** What the memory holds, without the header the file starts with. */
const body = (text: string) =>
  text
    .split("\n")
    .filter((l) => !/^# Mémoire de Claude/.test(l) && !/^Ce que Claude retient/.test(l))
    .join("\n")
    .trim();

/**
 * Adds bullets (skipping ones already there) and removes the lines that contain a `remove` text.
 * Returns the new content and how many lines were removed.
 */
export function editMemory(path: string, scope: MemoryScope, change: { add?: string[]; remove?: string[] }, name?: string): { text: string; removed: number; long: boolean } {
  let text = readMemory(path) || header(scope, name);
  let removed = 0;
  for (const r of change.remove ?? []) {
    const needle = r.trim();
    if (!needle) continue;
    const lines = text.split("\n");
    const kept = lines.filter((l) => !(l.trim().startsWith("-") && l.includes(needle)));
    removed += lines.length - kept.length;
    text = kept.join("\n");
  }
  const present = new Set(text.split("\n").map((l) => l.replace(/^\s*-\s*/, "").trim()));
  const added = (change.add ?? []).map((a) => a.replace(/^\s*-\s*/, "").replace(/\s+/g, " ").trim()).filter((a) => a && !present.has(a));
  if (added.length) {
    const base = text.replace(/\s*$/, "");
    const afterList = base.split("\n").at(-1)?.trim().startsWith("-");
    text = `${base}\n${afterList ? "" : "\n"}${added.map((a) => `- ${a}`).join("\n")}\n`;
  }
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  return { text, removed, long: body(text).length > LONG };
}

/** The memory section of the system prompt (empty memories say so, so Claude knows where to write). */
export function memoryPrompt(projectDir: string): string {
  const cap = (t: string) => (t.length > 6000 ? `${t.slice(0, 6000)}\n(… cut: the file is too long, merge it)` : t);
  const global = body(readMemory(globalMemoryPath()));
  const project = body(readMemory(join(projectDir, MEMORY_FILE)));
  return [
    "Memory (yours, kept with the `memory` tool; the user may edit it too):",
    "## All the user's videos (global)",
    global ? cap(global) : "(empty)",
    "## This project",
    project ? cap(project) : "(empty)",
  ].join("\n");
}
