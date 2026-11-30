import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  type Asset,
  type CaptureEvent,
  type CutoutPiece,
  type FrameRange,
  type LookItem,
  type MediaClip,
  type Montage,
  type RenderAsset,
  type SubjectTrack,
  type TimelineProps,
  effectiveGrade,
  mergeRanges,
  montageDuration,
  planSegments,
  previewFile,
  segmentDescriptor,
  stableStringify,
} from "@cezane/core";
import { audibleClips, audioKey, type Bus, mixAudio } from "./audio";
import { CUTOUT_VERSION } from "./cutout";
import { lutContents, lutHash, lutPath } from "./grade";
import { CACHE_DIR, ffmpeg, REPO_DIR, sha256 } from "./proc";
import type { RenderWorker } from "./worker";

export type RenderEnv = {
  worker: RenderWorker;
  projectDir: string;
  assets: Map<string, Asset>;
  baseUrl: string; // where the cezane server serves /files
};

const REMOTION_SRC = join(REPO_DIR, "packages/remotion/src");

/** Code versions: one per graphic component file, one for the rest of the Remotion code. */
export function codeVersions(): { component: (name: string) => string; render: string } {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|css|json|jpe?g|png|webp|woff2?)$/.test(f)) files.push(p);
    }
  };
  if (existsSync(REMOTION_SRC)) walk(REMOTION_SRC);
  // Static files (painted plates) change the look too.
  const publicDir = join(REMOTION_SRC, "..", "public");
  if (existsSync(publicDir)) walk(publicDir);
  const gfx = new Map<string, string>();
  const rest: string[] = [];
  for (const f of files.sort()) {
    const rel = relative(REMOTION_SRC, f);
    const text = readFileSync(f);
    const m = /^graphics\/([^/]+)\.tsx$/.exec(rel);
    if (m) gfx.set(m[1]!, sha256(text));
    else rest.push(`${rel}:${sha256(text)}`);
  }
  return { component: (n) => gfx.get(n) ?? "none", render: sha256(rest.join("|")) };
}

/** Interaction log of a screen recording. */
function captureEvents(a: Asset): CaptureEvent[] | undefined {
  const p = a.derived.events && join(CACHE_DIR, a.hash, a.derived.events);
  if (!p || !existsSync(p)) return undefined;
  const doc = JSON.parse(readFileSync(p, "utf8")) as { events: CaptureEvent[] };
  return doc.events;
}

const subjectMemo = new Map<string, SubjectTrack>();
/** The subject track of an asset, thinned to ~10 samples per second (render props, Claude's overview). */
export function subjectTrack(a: Asset): SubjectTrack | undefined {
  const p = a.derived.subject && join(CACHE_DIR, a.hash, a.derived.subject);
  if (!p || !existsSync(p)) return undefined;
  const key = `${p}@${statSync(p).mtimeMs}`;
  if (!subjectMemo.has(key)) {
    const doc = JSON.parse(readFileSync(p, "utf8")) as { fps: number; frames: number[][] };
    const step = Math.max(1, Math.round(doc.fps / 10));
    for (const k of subjectMemo.keys()) if (k.startsWith(`${p}@`)) subjectMemo.delete(k);
    subjectMemo.set(key, { fps: doc.fps / step, frames: doc.frames.filter((_, i) => i % step === 0) });
  }
  return subjectMemo.get(key);
}

export function fileUrl(env: Pick<RenderEnv, "baseUrl">, a: Asset, file: string | undefined): string | undefined {
  return file ? `${env.baseUrl}/files/cache/${a.hash}/${file}` : undefined;
}

/**
 * What the props are for: the player and `look` (proxies, the sound in the composition) or an
 * export (full-resolution copies and cutouts, silent: ffmpeg mixes the soundtrack).
 */
export type PropsMode = "preview" | "export";

/** The cut-out pieces of a source; a cutout of the whole source (before 2026-11-30) counts as one full-resolution piece. */
export function cutoutPieces(a: Asset): CutoutPiece[] {
  const out = [...(a.derived.cutouts ?? [])];
  if (a.derived.cutout && a.duration) out.push({ start: 0, end: a.duration, file: a.derived.cutout, res: "full" });
  return out;
}

const loudnessMemo = new Map<string, number | undefined>();
/** Integrated loudness of a source, from its analysis. */
function loudnessOf(a: Asset): number | undefined {
  const p = a.derived.analysis && join(CACHE_DIR, a.hash, a.derived.analysis);
  if (!p || !existsSync(p)) return undefined;
  const key = `${p}@${statSync(p).mtimeMs}`;
  if (!loudnessMemo.has(key)) loudnessMemo.set(key, (JSON.parse(readFileSync(p, "utf8")) as { loudness?: number }).loudness);
  return loudnessMemo.get(key);
}

/** What the composition needs about each asset, for the player (`preview`) or an export. */
export function renderAssets(m: Montage | undefined, env: Pick<RenderEnv, "assets" | "baseUrl">, mode: PropsMode = "preview"): Record<string, RenderAsset> {
  const assets: Record<string, RenderAsset> = {};
  const preset = m?.audio.voice ?? "none";
  for (const a of env.assets.values()) {
    const video = mode === "export" ? (a.derived.normalized ?? previewFile(a)) : previewFile(a);
    const url = a.kind === "audio" ? fileUrl(env, a, a.derived.audio) : fileUrl(env, a, video);
    if (!url) continue;
    const pieces = cutoutPieces(a).filter((p) => mode === "preview" || p.res === "full");
    // The player prefers the light pieces; an export only has full-resolution ones.
    pieces.sort((x, y) => (x.res === y.res ? 0 : x.res === "proxy" ? -1 : 1));
    assets[a.id] = {
      kind: a.kind,
      url,
      width: a.width,
      height: a.height,
      duration: a.duration,
      cutouts: pieces.length ? pieces.map((p) => ({ start: p.start, end: p.end, url: fileUrl(env, a, p.file)! })) : undefined,
      subject: subjectTrack(a),
      footage: a.provenance.type === "import",
      events: captureEvents(a),
      ...(mode === "preview" && a.derived.audio
        ? { audioUrl: fileUrl(env, a, a.derived.audio), voiceUrl: preset !== "none" ? fileUrl(env, a, a.derived.voices?.[preset]) : undefined, loudness: loudnessOf(a) }
        : {}),
    };
  }
  return assets;
}

export function timelineProps(m: Montage, env: Pick<RenderEnv, "assets" | "baseUrl"> & { projectDir?: string }, mode: PropsMode = "preview"): TimelineProps {
  return { montage: m, assets: renderAssets(m, env, mode), luts: lutContents(m, env.projectDir) };
}

/** Where the montage's voice clips get their sound: the rush already through the voice chain when it is there. */
export function voiceSources(m: Montage, assets: Map<string, Asset>) {
  const preset = m.audio.voice;
  const raw = (a: Asset) => (a.derived.audio ? join(CACHE_DIR, a.hash, a.derived.audio) : undefined);
  const processed = (a: Asset) => (preset !== "none" && a.derived.voices?.[preset] ? join(CACHE_DIR, a.hash, a.derived.voices[preset]) : undefined);
  const voiceClips = audibleClips(m, assets, raw).filter((c) => c.bus === "voice");
  const voiceProcessed = preset !== "none" && voiceClips.length > 0 && voiceClips.every((c) => processed(assets.get(c.clip.assetId)!));
  const wavPath = (a: Asset, bus: Bus) => (voiceProcessed && bus === "voice" ? processed(a) : raw(a));
  return { wavPath, voiceProcessed };
}

export type RenderResult = { keys: string[]; changed: FrameRange[]; rendered: number; total: number; seconds: number };

/**
 * Renders a montage to `out`: only the segments whose content changed are rendered again,
 * the soundtrack is mixed apart, then everything is joined without re-encoding.
 */
export async function renderMontage(
  m: Montage,
  env: RenderEnv,
  out: string,
  prevKeys: string[],
  onProgress: (p: number, label: string) => void,
): Promise<RenderResult> {
  const t0 = performance.now();
  const total = montageDuration(m);
  if (total === 0) throw new Error("the montage is empty");
  const versions = codeVersions();
  const ctx = {
    assetHash: (id: string) => env.assets.get(id)?.hash ?? `missing:${id}`,
    componentVersion: versions.component,
    renderVersion: versions.render,
    cutoutHash: (id: string) => `${env.assets.get(id)?.hash}:cutout-v${CUTOUT_VERSION}`,
    gradeOf: (c: MediaClip) => {
      const a = env.assets.get(c.assetId);
      const g = a && effectiveGrade(c, m.settings, a.provenance.type === "import");
      if (!g) return null;
      const path = lutPath(g.lut, env.projectDir);
      return `${path ? lutHash(path) : g.lut}@${g.intensity}:${g.vignette}`;
    },
  };
  const segs = planSegments(m);
  const keys = segs.map((s) => sha256(stableStringify(segmentDescriptor(m, s, ctx))));
  const segDir = join(env.projectDir, ".cezane/segments");
  const audioDir = join(env.projectDir, ".cezane/audio");
  mkdirSync(segDir, { recursive: true });
  mkdirSync(audioDir, { recursive: true });
  const props = timelineProps(m, env, "export");
  const todo = segs.map((s, i) => ({ s, key: keys[i]! })).filter(({ key }) => !existsSync(join(segDir, `${key}.mp4`)));
  const todoFrames = todo.reduce((n, x) => n + x.s.end - x.s.start, 0);
  let doneFrames = 0;
  const videoShare = 0.85;
  for (const { s, key } of todo) {
    const len = s.end - s.start;
    const tmp = join(segDir, `${key}.tmp.mp4`);
    await env.worker.request("segment", { props, start: s.start, end: s.end, out: tmp }, (p) =>
      onProgress(((doneFrames + p * len) / Math.max(1, todoFrames)) * videoShare, `segments ${todo.indexOf(todo.find((x) => x.key === key)!) + 1}/${todo.length}`),
    );
    renameSync(tmp, join(segDir, `${key}.mp4`));
    doneFrames += len;
  }
  onProgress(videoShare, "son");
  const { wavPath, voiceProcessed } = voiceSources(m, env.assets);
  const audio = join(audioDir, `${audioKey(m, env.assets, wavPath)}.m4a`);
  await mixAudio(m, env.assets, wavPath, audio, (p) => onProgress(videoShare + p * 0.1, "son"), { voiceProcessed });
  onProgress(0.96, "assemblage");
  const list = join(segDir, `concat-${Date.now()}.txt`);
  await Bun.write(list, keys.map((k) => `file '${join(segDir, `${k}.mp4`)}'`).join("\n"));
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-i", audio, "-map", "0:v", "-map", "1:a", "-c", "copy", "-movflags", "+faststart", "-t", (total / m.settings.fps).toFixed(3), out]);
  await Bun.$`rm -f ${list}`.quiet();
  const prev = new Set(prevKeys);
  const changed = mergeRanges(segs.filter((_, i) => !prev.has(keys[i]!)));
  return { keys, changed, rendered: todo.length, total: segs.length, seconds: (performance.now() - t0) / 1000 };
}

/** One image with several labeled frames (and optional zoomed regions), for Claude. */
export async function look(m: Montage, env: RenderEnv, items: LookItem[], out: string, columns?: number): Promise<string> {
  await env.worker.request("look", { props: { ...timelineProps(m, env, "preview"), items, columns }, out });
  return out;
}

export async function still(m: Montage, env: RenderEnv, frame: number, out: string, scale = 0.5): Promise<string> {
  await env.worker.request("still", { props: timelineProps(m, env, "preview"), frame, out, scale });
  return out;
}
