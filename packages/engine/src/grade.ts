import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Montage } from "@cezane/core";
import { CEZANE_HOME, REPO_DIR, sha256 } from "./proc";

const BUILTIN = join(REPO_DIR, "assets/luts");
const USER = join(CEZANE_HOME, "luts");

/** Where a LUT name points: the project's luts/, then ~/Cezane/luts, then the built-in ones. */
export function lutPath(name: string, projectDir?: string): string | undefined {
  const file = name.endsWith(".cube") ? name : `${name}.cube`;
  for (const dir of [projectDir && join(projectDir, "luts"), USER, BUILTIN]) if (dir && existsSync(join(dir, file))) return join(dir, file);
  return undefined;
}

/** Every LUT available to a project, by name. */
export function listLuts(projectDir?: string): string[] {
  const names = new Set<string>();
  for (const dir of [BUILTIN, USER, projectDir && join(projectDir, "luts")])
    if (dir && existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith(".cube")) names.add(basename(f, ".cube"));
  return [...names].sort();
}

const lutHashes = new Map<string, string>();
/** Content hash of a LUT file (so editing a .cube invalidates what used it). */
export function lutHash(path: string): string {
  if (!lutHashes.has(path)) lutHashes.set(path, sha256(readFileSync(path)).slice(0, 10));
  return lutHashes.get(path)!;
}

/**
 * The .cube content of every LUT a montage's grades use, by name: the composition applies them live
 * on the GPU (in the player and in an export alike), so a grade never needs a copy of the footage.
 */
export function lutContents(m: Montage, projectDir?: string): Record<string, string> {
  const names = new Set<string>();
  if (m.settings.grade && m.settings.grade.lut !== "none") names.add(m.settings.grade.lut);
  for (const t of m.tracks) for (const c of t.clips) if (c.type === "media" && c.grade && c.grade.lut !== "none") names.add(c.grade.lut);
  const out: Record<string, string> = {};
  for (const n of names) {
    const p = lutPath(n, projectDir);
    if (p) out[n] = readFileSync(p, "utf8");
  }
  return out;
}
