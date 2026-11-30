import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Asset, type CutoutPiece, previewFile } from "@cezane/core";
import { cacheDir, ffmpeg, PACKAGED, REPO_DIR, run, runOk } from "./proc";

const VISION_DIR = join(REPO_DIR, "native/vision");
const VISION_BUILD = join(VISION_DIR, ".build/release/cezane-vision");
/** Prebuilt by scripts/release-mac.ts into the packaged runtime (bin/cezane-vision). */
export const VISION_PREBUILT = join(REPO_DIR, "bin/cezane-vision");

/** The Apple Vision helper: the prebuilt one when shipped, else built from native/vision in the checkout. */
async function visionBin(): Promise<string> {
  if (process.env.CEZANE_VISION_BIN) return process.env.CEZANE_VISION_BIN;
  if (existsSync(VISION_PREBUILT)) return VISION_PREBUILT;
  if (PACKAGED) throw new Error(`cezane-vision missing from the app (${VISION_PREBUILT})`);
  if (!existsSync(VISION_BUILD)) await runOk(["swift", "build", "-c", "release"], { cwd: VISION_DIR });
  return VISION_BUILD;
}

/** Bumped when the matte or the subject track changes (v3: edge-aware matte, subject track with hair top). */
export const CUTOUT_VERSION = 3;

/** The merged subject track of a source (rows of every cut-out piece, sorted by time). */
export const SUBJECT_FILE = `subject-v${CUTOUT_VERSION}.json`;

const merging = new Map<string, Promise<void>>();
/** Adds a piece's subject rows (times relative to the piece) to the merged track of the source. */
async function mergeSubject(file: string, piece: string, offset: number, span: { start: number; end: number }) {
  const prev = merging.get(file) ?? Promise.resolve();
  const next = prev.then(async () => {
    if (!existsSync(piece)) return;
    const add = JSON.parse(readFileSync(piece, "utf8")) as { fps: number; frames: number[][] };
    const doc = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { fps: number; frames: number[][] }) : { fps: add.fps, frames: [] };
    const rows = doc.frames.filter((r) => r[0]! < span.start - 1e-3 || r[0]! >= span.end - 1e-3);
    for (const r of add.frames) rows.push([+(r[0]! + offset).toFixed(4), ...r.slice(1)]);
    rows.sort((a, b) => a[0]! - b[0]!);
    writeFileSync(`${file}.tmp`, JSON.stringify({ fps: add.fps || doc.fps, frames: rows }));
    renameSync(`${file}.tmp`, file);
  });
  merging.set(file, next.catch(() => undefined));
  return next;
}

/**
 * Person cutout (transparent background) of one passage of a source, with Apple Vision, plus its
 * subject rows (silhouette box and face per frame) merged into the source's subject track.
 * `res`: from the proxy (player, look) or from the full-resolution copy (export). Cached per
 * passage, resolution and quality.
 */
export async function cutoutPiece(
  asset: Asset,
  span: { start: number; end: number },
  res: CutoutPiece["res"],
  onProgress: (p: number) => void = () => {},
  quality: "fast" | "balanced" | "accurate" = "balanced",
): Promise<{ piece: CutoutPiece; subject: string }> {
  const dir = cacheDir(asset.hash);
  const fps = 30; // proxies and full-resolution copies are 30 fps
  const start = Math.max(0, Math.round(span.start * fps) / fps);
  const end = Math.max(start + 1 / fps, Math.round(span.end * fps) / fps);
  const name = `cutout-v${CUTOUT_VERSION}-${quality}-${res}-${start.toFixed(3)}-${end.toFixed(3)}.webm`;
  const pieceSubject = join(dir, `${name}.subject.json`);
  const src = res === "full" ? asset.derived.normalized : previewFile(asset);
  if (!src) throw new Error(`asset ${asset.id} is not ingested yet`);
  if (!existsSync(join(dir, name))) {
    // The passage alone, frame-exact from `start`: Vision reads whole files.
    const clip = join(dir, `${name}.src.mp4`);
    const dur = end - start;
    await ffmpeg(["-ss", start.toFixed(4), "-i", join(dir, src), "-t", dur.toFixed(4), "-an", "-c:v", "h264_videotoolbox", "-b:v", res === "full" ? "14M" : "4M", "-g", "15", clip], { duration: dur });
    const tmp = join(dir, `${name}.tmp.webm`);
    try {
      const r = await run([await visionBin(), "cutout", clip, tmp, "--quality", quality, "--subject", pieceSubject], {
        onStdout: (s) => {
          const m = /progress ([\d.]+)/.exec(s.split("\n").filter(Boolean).at(-1) ?? "");
          if (m) onProgress(Number(m[1]));
        },
      });
      if (r.code !== 0) throw new Error(`cutout failed: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
      renameSync(tmp, join(dir, name));
    } finally {
      rmSync(clip, { force: true });
      rmSync(tmp, { force: true });
    }
  }
  await mergeSubject(join(dir, SUBJECT_FILE), pieceSubject, start, { start, end });
  return { piece: { start, end, file: name, res }, subject: SUBJECT_FILE };
}

/** Person cutout of a still image (PNG with alpha). */
export async function cutoutImage(input: string, out: string): Promise<void> {
  await runOk([await visionBin(), "mask-image", input, out, "--quality", "accurate"]);
}
