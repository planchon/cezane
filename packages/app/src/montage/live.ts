import type { Clip, Montage, Op } from "@cezane/core";
import { useSyncExternalStore } from "react";
import { post } from "../api";
import { attempt } from "../ui/toast";

/**
 * Changes made in the Properties panel, shown by the player before the server has them: a slider
 * or a hovered font moves the montage live, and one revision is saved when the gesture ends.
 * Targets: a clip id, or "settings" (the reel's settings). Per target, two layers:
 * - draft: shown but not saved (a slider moving, a font hovered); dropped on cancel;
 * - saved: sent to the server, shown until its state reaches that revision.
 */
type Layer = Record<string, unknown>;
type Patch = { draft?: Layer; saved?: { set: Layer; until?: number } };

let patches: Record<string, Patch> = {};
const subs = new Set<() => void>();
const notify = () => subs.forEach((s) => s());

export const SETTINGS = "settings";

function put(target: string, p: Patch | undefined) {
  const { [target]: _, ...rest } = patches;
  patches = p && (p.draft || p.saved) ? { ...rest, [target]: p } : rest;
  notify();
}

/** Shows a change on the player without saving it. */
export function preview(target: string, set: Layer) {
  const p = patches[target];
  put(target, { ...p, draft: merge(p?.draft ?? {}, set) });
}

/** Drops what was only shown (a hovered font, an edit cancelled with Escape). */
export function revert(target: string) {
  const p = patches[target];
  if (p?.draft) put(target, { saved: p.saved });
}

/**
 * Saves a change as one revision signed by the user (⌘Z undoes it). The player keeps showing it
 * until the server's state reaches that revision.
 */
export async function save(target: string, set: Layer, reason = "Propriétés") {
  const p = patches[target];
  const saved = { set: merge(p?.saved?.set ?? {}, set) };
  put(target, { saved });
  const op: Op = target === SETTINGS ? { op: "set_settings", set } : { op: "update_clip", id: target, set };
  const r = await attempt(() => post<{ revision: number }>("/api/edit", { ops: [op], author: "user", reason }));
  const cur = patches[target];
  if (cur?.saved !== saved) return; // saved again meanwhile: that save settles it
  put(target, { draft: cur.draft, saved: r ? { ...saved, until: r.revision } : undefined });
}

/** The server's state reached `revision`: the saves it includes leave the overlay. */
export function settle(revision: number) {
  let changed = false;
  const next: Record<string, Patch> = {};
  for (const [k, p] of Object.entries(patches)) {
    const done = p.saved?.until !== undefined && p.saved.until <= revision;
    if (done) changed = true;
    const q = done ? { draft: p.draft } : p;
    if (q.draft || q.saved) next[k] = q;
  }
  if (!changed) return;
  patches = next;
  notify();
}

/** Forgets every change not on the server yet (another reel, another project). */
export function clearLive() {
  if (!Object.keys(patches).length) return;
  patches = {};
  notify();
}

const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => void subs.delete(fn);
};
export const useLive = () => useSyncExternalStore(subscribe, () => patches);

const isObj = (v: unknown): v is Layer => typeof v === "object" && v !== null && !Array.isArray(v);
const dropNulls = (o: Layer) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

/** `update_clip` merging: graphic props are merged, null removes a field or a prop. */
function merge(cur: Layer, set: Layer): Layer {
  const out: Layer = { ...cur, ...set };
  if (isObj(cur.props) && isObj(set.props)) out.props = { ...cur.props, ...set.props };
  return out;
}

function applyTo<T extends Layer>(base: T, p: Patch): T {
  let out: Layer = base;
  for (const set of [p.saved?.set, p.draft]) {
    if (!set) continue;
    const next: Layer = dropNulls({ ...out, ...set });
    if (isObj(set.props)) next.props = dropNulls({ ...(isObj(out.props) ? out.props : {}), ...set.props });
    out = next;
  }
  return out as T;
}

/** The montage with the changes not on the server yet on top. */
export function withLive(m: Montage, live: Record<string, Patch>): Montage {
  if (!Object.keys(live).length) return m;
  const settings = live[SETTINGS] ? applyTo(m.settings, live[SETTINGS]) : m.settings;
  return {
    ...m,
    settings,
    tracks: m.tracks.map((t) => (t.clips.some((c) => live[c.id]) ? { ...t, clips: t.clips.map((c) => (live[c.id] ? (applyTo(c as Layer, live[c.id]!) as Clip) : c)) } : t)),
  };
}
