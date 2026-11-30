import { BED_DB, type Asset, type CutoutPiece, type FrameRange, type Montage, type Track } from "./schema";
import { planSegments, type SegmentContext, segmentDescriptor, stableStringify } from "./segments";
import { mainClipsIn } from "./subject";
import { clipEnd } from "./timeline";

/** The video file everything works on: the proxy, else (older imports, images) the normalized copy. */
export const previewFile = (a: Pick<Asset, "derived">): string | undefined => a.derived.proxy ?? a.derived.normalized;

/**
 * A passage of a source a montage needs cut out: [start, end) seconds of the source, shown from
 * timeline frame `from` to `to` by the clip `clipId` (the graphic, for text behind a person), whose
 * media clip starts at `clipStart` from `srcIn` at `speed`.
 */
export type CutoutNeed = { assetId: string; clipId: string; start: number; end: number; from: number; to: number; clipStart: number; srcIn: number; speed: number };

/** Source time (s) a cutout need shows at timeline frame `f`. */
export const needTimeAt = (n: CutoutNeed, f: number, fps: number) => n.srcIn + ((f - n.clipStart) / fps) * n.speed;

/**
 * What the montage needs cut out, per source: the visible window of each cutout clip, and of the
 * main-track clips under each `behind` graphic (only while the graphic shows).
 */
export function cutoutNeeds(m: Montage): CutoutNeed[] {
  const fps = m.settings.fps;
  const out: CutoutNeed[] = [];
  const need = (clipId: string, c: { assetId: string; srcIn: number; speed: number; start: number }, from: number, to: number): CutoutNeed => ({
    assetId: c.assetId,
    clipId,
    start: c.srcIn + ((from - c.start) / fps) * c.speed,
    end: c.srcIn + ((to - c.start) / fps) * c.speed,
    from,
    to,
    clipStart: c.start,
    srcIn: c.srcIn,
    speed: c.speed,
  });
  for (const t of m.tracks) {
    if (t.hidden) continue;
    for (const c of t.clips) {
      if (c.type === "media" && c.cutout) out.push(need(c.id, c, c.start, clipEnd(c)));
      if (c.type === "graphic" && c.behind)
        for (const mc of mainClipsIn(m, c.start, clipEnd(c))) out.push(need(c.id, mc, Math.max(c.start, mc.start), Math.min(clipEnd(c), clipEnd(mc))));
    }
  }
  return out;
}

/** Cutout passages are computed on a grid of this many seconds, so a trim does not recompute them. */
export const CUTOUT_GRID = 2;

/**
 * The passages to cut out for some needs of one source: widened to the grid (a slightly longer clip
 * reuses the same piece) and merged when they touch. `duration` caps the end.
 */
export function cutoutPassages(needs: { start: number; end: number }[], duration?: number, grid = CUTOUT_GRID): { start: number; end: number }[] {
  const spans = needs
    .map((n) => ({ start: Math.max(0, Math.floor(n.start / grid) * grid), end: Math.ceil(n.end / grid) * grid }))
    .map((n) => ({ start: n.start, end: duration ? Math.min(duration, n.end) : n.end }))
    .filter((n) => n.end > n.start)
    .sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** The cut-out pieces of a source that cover [start, end), best resolution first; undefined if none does. */
export function pieceCovering(pieces: CutoutPiece[] | undefined, start: number, end: number, res?: CutoutPiece["res"]): CutoutPiece | undefined {
  const eps = 1e-3;
  return (pieces ?? [])
    .filter((p) => (!res || p.res === res) && p.start <= start + eps && p.end >= end - eps)
    .sort((a, b) => (a.res === b.res ? a.end - a.start - (b.end - b.start) : a.res === "full" ? -1 : 1))[0];
}

/**
 * A LUT at an intensity: each grid point moved from the identity toward the LUT. Trilinear sampling
 * of this LUT gives exactly the original LUT blended with the image at that intensity, in one pass.
 */
export function blendCube(content: string, intensity: number): string {
  if (intensity >= 0.999) return content;
  const lines = content.split(/\r?\n/);
  const size = Number(/^\s*LUT_3D_SIZE\s+(\d+)/m.exec(content)?.[1] ?? 0);
  if (!size) return content;
  const min = /^\s*DOMAIN_MIN\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)/m.exec(content)?.slice(1).map(Number) ?? [0, 0, 0];
  const max = /^\s*DOMAIN_MAX\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)/m.exec(content)?.slice(1).map(Number) ?? [1, 1, 1];
  let i = 0;
  const k = Math.max(0, intensity);
  const out = lines.map((line) => {
    const v = /^\s*([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s*$/.exec(line);
    if (!v) return line;
    // .cube order: red changes fastest, then green, then blue.
    const r = i % size;
    const g = Math.floor(i / size) % size;
    const b = Math.floor(i / (size * size));
    i++;
    const id = [r, g, b].map((x, c) => min[c]! + ((max[c]! - min[c]!) * x) / (size - 1));
    return [1, 2, 3].map((c) => (id[c - 1]! + (Number(v[c]) - id[c - 1]!) * k).toFixed(6)).join(" ");
  });
  return out.join("\n");
}

/**
 * The passages of `after` whose content is new: segments whose descriptor appears nowhere in
 * `before` (a shift in time is not a change). Merged when they touch.
 */
export function changedPassages(before: Montage, after: Montage, ctx: SegmentContext): FrameRange[] {
  const seen = new Set(planSegments(before).map((s) => stableStringify(segmentDescriptor(before, s, ctx))));
  const out: FrameRange[] = [];
  for (const s of planSegments(after)) {
    if (seen.has(stableStringify(segmentDescriptor(after, s, ctx)))) continue;
    const last = out.at(-1);
    if (last && last.end === s.start) last.end = s.end;
    else out.push({ ...s });
  }
  return out;
}

/**
 * Three buses: voice (A-roll and voice tracks, through the voice chain), music (under the voice: bed
 * or sidechain), sfx (straight in, after the ducking, before loudnorm).
 */
export type Bus = "voice" | "music" | "sfx";

export function busOf(t: Pick<Track, "kind" | "role">): Bus {
  if (t.role === "sfx") return "sfx";
  if (t.role === "music" || (t.kind === "audio" && t.role !== "voice")) return "music";
  return "voice";
}

/** Gain (dB) on the music bus that puts it `bedDb` under the voice, from their integrated loudness. */
export const bedGainDb = (voiceLufs: number, musicLufs: number, bedDb = BED_DB) =>
  Math.round(Math.min(20, Math.max(-40, voiceLufs - Math.abs(bedDb) - musicLufs)) * 100) / 100;
