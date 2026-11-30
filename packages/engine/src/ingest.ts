import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { Analysis, Asset, Derived, Transcript } from "@cezane/core";
import { cacheDir, ffmpeg, FFMPEG, MODELS_DIR, run, runOk } from "./proc";
import { type Probe, probe } from "./probe";

export const WHISPER = Bun.which("whisper-cli") ?? "/opt/homebrew/bin/whisper-cli";
/** whisper.cpp model, from huggingface.co/ggerganov/whisper.cpp (downloaded by the setup, see server setup.ts). */
export const WHISPER_MODEL_FILE = "ggml-large-v3-turbo-q5_0.bin";
export const WHISPER_MODEL = join(MODELS_DIR, WHISPER_MODEL_FILE);

/** Long side cap of the full-resolution copy: room to zoom into a 1080x1920 frame. */
const MAX_LONG_SIDE = 2560;
/** Long side of the proxy, the copy everything works on (player, look, cutout): 540x960 for a vertical video. */
export const PROXY_LONG_SIDE = 960;

/** One transcription at a time across the server: whisper takes the GPU and a lot of memory. */
let whisperQueue: Promise<unknown> = Promise.resolve();
function oneWhisperAtATime<T>(f: () => Promise<T>): Promise<T> {
  const run = whisperQueue.then(f, f);
  whisperQueue = run.catch(() => undefined);
  return run;
}

/** ffmpeg arguments of an H.264 copy: constant 30 fps, rotation applied, keyframe every 0.5 s. */
function h264Copy(sourcePath: string, scale: string, bitrate: string, out: string): string[] {
  // Decoded on the Mac's media engine (HEVC from iPhones and drones is costly in software);
  // ffmpeg falls back to software decoding when the format is not supported there.
  return ["-hwaccel", "videotoolbox", "-i", sourcePath, "-map", "0:v:0", "-vf", `${scale},fps=30,format=yuv420p`, "-c:v", "h264_videotoolbox", "-b:v", bitrate, "-g", "15", "-an", "-movflags", "+faststart", out];
}

const scaleTo = (w: number, h: number, longSide: number) =>
  Math.max(w, h) > longSide ? (w >= h ? `scale=${longSide}:-2` : `scale=-2:${longSide}`) : "scale=trunc(iw/2)*2:trunc(ih/2)*2";

export type IngestOptions = {
  transcribe?: boolean;
  /** Each derived file as soon as it exists (the asset stays "ingesting" until the end). */
  onDerived?: (patch: Partial<Asset>) => void;
};

/**
 * Computes everything that only depends on the source file, once, in the global cache.
 * Each step is skipped when its output already exists (same file in two projects = done once).
 *
 * Two branches run side by side: the image (proxy, thumbnails, scene changes) on the video engine,
 * the sound (wav, silences, waveform, transcript) on the CPU and the GPU. Each result is published
 * through `onDerived` as soon as it exists. The full-resolution copy is not made here: see `ensureFullRes`.
 */
export async function ingest(
  asset: Asset,
  sourcePath: string,
  info: Probe,
  onProgress: (p: number, label: string) => void,
  opts: IngestOptions = {},
): Promise<Partial<Asset>> {
  const dir = cacheDir(asset.hash);
  const derived: Derived = { ...asset.derived };
  const out = (f: string) => join(dir, f);
  const have = (f: string) => existsSync(out(f));
  const publish = (d: Partial<Derived>, extra: Partial<Asset> = {}) => {
    Object.assign(derived, d);
    opts.onDerived?.({ ...extra, derived: { ...derived } });
  };

  if (asset.kind === "image") {
    if (!have("image.png")) await ffmpeg(["-i", sourcePath, "-frames:v", "1", "-vf", `scale='min(${MAX_LONG_SIDE},iw)':-2`, out("image.png")]);
    if (!have("poster.jpg")) await ffmpeg(["-i", out("image.png"), "-vf", "scale=-2:480", "-q:v", "4", out("poster.jpg")]);
    return { derived: { ...derived, normalized: "image.png", poster: "poster.jpg" }, status: "ready" };
  }

  let duration = info.duration ?? 0;
  const patch: Partial<Asset> = {};
  const transcribe = info.hasAudio && (opts.transcribe ?? asset.kind === "video");
  // Progress: the share of each branch, and what each one is doing now.
  const weights = { image: asset.kind === "video" ? 2 : 0, sound: info.hasAudio ? 1 + (transcribe ? 2 : 0) : 0 };
  const done = { image: 0, sound: 0 };
  const label = { image: "", sound: "" };
  const report = () => {
    const total = weights.image + weights.sound || 1;
    const p = (done.image * weights.image + done.sound * weights.sound) / total;
    onProgress(Math.min(0.99, p), [label.image, label.sound].filter(Boolean).join(" + ") || "import");
  };
  const step = (branch: keyof typeof done, name: string, p?: number) => {
    label[branch] = name;
    if (p !== undefined) done[branch] = p;
    report();
  };

  // Scene changes come from the image, silences and loudness from the sound: one analysis.json.
  let scenes: number[] | undefined;
  let soundAnalysis: Omit<Analysis, "scenes"> | undefined;
  const writeAnalysis = async () => {
    if (!soundAnalysis && info.hasAudio) return;
    await Bun.write(out("analysis.json"), JSON.stringify({ silences: [], ...soundAnalysis, scenes: scenes ?? [] } satisfies Analysis));
    publish({ analysis: "analysis.json" });
  };
  const analysisDone = (() => {
    if (!have("analysis.json")) return false;
    try {
      const a = JSON.parse(readFileSync(out("analysis.json"), "utf8")) as Partial<Analysis> & { v?: number };
      return Array.isArray(a.scenes) && (asset.kind !== "video" || a.v === 2);
    } catch {
      return false;
    }
  })();

  const image = async () => {
    if (asset.kind !== "video") return;
    step("image", "proxy", 0);
    if (!have("proxy.mp4")) {
      const w = info.width ?? 1920;
      const h = info.height ?? 1080;
      await ffmpeg(h264Copy(sourcePath, scaleTo(w, h, PROXY_LONG_SIDE), "4M", out("proxy.tmp.mp4")), { duration, onProgress: (p) => step("image", "proxy", p * 0.7) });
      renameSync(out("proxy.tmp.mp4"), out("proxy.mp4"));
    }
    // Screencasts (WebM) carry no duration in their container: read it from the proxy.
    if (!info.duration) {
      duration = (await probe(out("proxy.mp4"))).duration ?? 0;
      patch.duration = duration;
    }
    publish({ proxy: "proxy.mp4" }, patch);
    step("image", "vignettes", 0.7);
    if (!have("thumbs.jpg")) {
      const fps = Math.max(0.01, 10 / Math.max(duration, 1));
      await ffmpeg(["-i", out("proxy.mp4"), "-vf", `fps=${fps},scale=-2:160,tile=10x1`, "-frames:v", "1", "-q:v", "5", out("thumbs.jpg")]);
    }
    if (!have("poster.jpg")) await ffmpeg(["-ss", String(Math.min(1, duration / 3)), "-i", out("proxy.mp4"), "-frames:v", "1", "-vf", "scale=-2:480", "-q:v", "4", out("poster.jpg")]);
    publish({ thumbs: "thumbs.jpg", poster: "poster.jpg" });
    step("image", "plans", 0.85);
    if (!analysisDone) {
      scenes = await analyzeScenes(out("proxy.mp4"));
      await writeAnalysis();
    }
    step("image", "", 1);
  };

  const sound = async () => {
    if (!info.hasAudio) {
      if (!analysisDone && asset.kind !== "video") await writeAnalysis();
      return;
    }
    step("sound", "audio", 0);
    if (!have("audio.wav")) {
      await ffmpeg(["-i", sourcePath, "-vn", "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", out("audio.tmp.wav")], { duration });
      renameSync(out("audio.tmp.wav"), out("audio.wav"));
    }
    publish({ audio: "audio.wav" });
    step("sound", "analyse", 0.15);
    if (!analysisDone) {
      soundAnalysis = await analyzeAudio(out("audio.wav"));
      if (asset.kind !== "video" || scenes) await writeAnalysis();
      else {
        // The silences are what the first cut needs: published now, the scene changes follow.
        await Bun.write(out("analysis.json"), JSON.stringify({ ...soundAnalysis, scenes: [] } satisfies Analysis));
        publish({ analysis: "analysis.json" });
      }
    } else publish({ analysis: "analysis.json" });
    if (!have("waveform.json")) await Bun.write(out("waveform.json"), JSON.stringify(await waveform(out("audio.wav"), duration)));
    publish({ waveform: "waveform.json" });
    if (transcribe) {
      step("sound", "transcription", 0.3);
      if (!have("transcript.v2.json")) {
        const t = await oneWhisperAtATime(() => transcribeFile(out("audio.wav"), dir));
        await Bun.write(out("transcript.v2.json"), JSON.stringify(t));
      }
      publish({ transcript: "transcript.v2.json" });
    }
    step("sound", "", 1);
  };

  await Promise.all([image(), sound()]);
  // Both branches are over: the scene changes are in analysis.json now (v2 marks the complete file).
  if (asset.kind === "video" && !analysisDone && have("analysis.json")) {
    const a = JSON.parse(readFileSync(out("analysis.json"), "utf8")) as Analysis;
    await Bun.write(out("analysis.json"), JSON.stringify({ ...a, ...soundAnalysis, scenes: scenes ?? a.scenes, v: 2 }));
  }
  return { ...patch, derived, status: "ready" };
}

/**
 * The full-resolution copy of a video (long side capped at 2560 px), made the first time an export
 * needs it: everything else works on the proxy.
 */
export async function ensureFullRes(asset: Asset, sourcePath: string, onProgress: (p: number) => void = () => {}): Promise<Partial<Asset>> {
  if (asset.kind !== "video") return {};
  const out = (f: string) => join(cacheDir(asset.hash), f);
  if (!existsSync(out("normalized.mp4"))) {
    const info = await probe(sourcePath);
    await ffmpeg(h264Copy(sourcePath, scaleTo(info.width ?? 1920, info.height ?? 1080, MAX_LONG_SIDE), "14M", out("normalized.tmp.mp4")), { duration: info.duration ?? asset.duration, onProgress });
    renameSync(out("normalized.tmp.mp4"), out("normalized.mp4"));
  }
  return { derived: { ...asset.derived, normalized: "normalized.mp4" } };
}

/**
 * The proxy of a video imported before proxies existed (it only has its full-resolution copy):
 * without it the player decodes the 2560 px copy, too heavy to cut smoothly from shot to shot.
 */
export async function ensureProxy(asset: Asset, sourcePath: string, onProgress: (p: number) => void = () => {}): Promise<Partial<Asset>> {
  if (asset.kind !== "video") return {};
  const out = (f: string) => join(cacheDir(asset.hash), f);
  if (!existsSync(out("proxy.mp4"))) {
    const info = await probe(sourcePath);
    await ffmpeg(h264Copy(sourcePath, scaleTo(info.width ?? 1920, info.height ?? 1080, PROXY_LONG_SIDE), "4M", out("proxy.tmp.mp4")), { duration: info.duration ?? asset.duration, onProgress });
    renameSync(out("proxy.tmp.mp4"), out("proxy.mp4"));
  }
  return { derived: { ...asset.derived, proxy: "proxy.mp4" } };
}

/** Scene changes (seconds), from the proxy. */
export async function analyzeScenes(video: string): Promise<number[]> {
  const v = await run([FFMPEG, "-hide_banner", "-nostats", "-i", video, "-vf", "scale=160:-2,select='gt(scene,0.32)',showinfo", "-an", "-f", "null", "-"]);
  return [...v.stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
}

/** Silences and integrated loudness, from the sound. */
export async function analyzeAudio(wav: string): Promise<Omit<Analysis, "scenes">> {
  const a = await run([FFMPEG, "-hide_banner", "-nostats", "-i", wav, "-af", "silencedetect=noise=-35dB:d=0.3,ebur128", "-f", "null", "-"]);
  const silences: Analysis["silences"] = [];
  let open: number | undefined;
  for (const line of a.stderr.split("\n")) {
    const s = /silence_start: ([\d.]+)/.exec(line);
    if (s) open = Number(s[1]);
    const e = /silence_end: ([\d.]+)/.exec(line);
    if (e && open !== undefined) {
      silences.push({ start: open, end: Number(e[1]) });
      open = undefined;
    }
  }
  const lufs = /I:\s+(-?[\d.]+) LUFS/.exec(a.stderr.split("Summary:").at(-1) ?? "");
  return { silences, loudness: lufs ? Number(lufs[1]) : undefined };
}

/** Silences, scene changes and integrated loudness, from ffmpeg filters. */
export async function analyze(wav: string, video?: string): Promise<Analysis> {
  const [a, scenes] = await Promise.all([analyzeAudio(wav), video ? analyzeScenes(video) : Promise.resolve([])]);
  return { ...a, scenes };
}

/** Peak envelope, 20 values per second, 0..1. */
async function waveform(wav: string, duration: number): Promise<number[]> {
  const r = Bun.spawn([FFMPEG, "-hide_banner", "-i", wav, "-ac", "1", "-ar", "2000", "-f", "f32le", "-"], { stdout: "pipe", stderr: "ignore" });
  const buf = await new Response(r.stdout).arrayBuffer();
  const samples = new Float32Array(buf);
  const per = 100; // 2000 Hz / 20 per second
  const peaks: number[] = [];
  for (let i = 0; i < samples.length; i += per) {
    let m = 0;
    for (let j = i; j < Math.min(i + per, samples.length); j++) m = Math.max(m, Math.abs(samples[j]!));
    peaks.push(+m.toFixed(3));
  }
  void duration;
  return peaks;
}

type WhisperJson = {
  result?: { language?: string };
  transcription: { offsets: { from: number; to: number }; text: string }[];
};

/** Word-level transcript with whisper.cpp on the GPU (one segment per word). */
export async function transcribeFile(wav: string, workDir: string): Promise<Transcript> {
  if (!existsSync(WHISPER_MODEL)) throw new Error(`modèle de transcription manquant (${WHISPER_MODEL}) : télécharge-le depuis l'Atelier, « Préparer Cezane »`);
  const w16 = join(workDir, "whisper16k.wav");
  await ffmpeg(["-i", wav, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", w16]);
  const base = join(workDir, "whisper");
  await runOk([WHISPER, "-m", WHISPER_MODEL, "-f", w16, "-l", "auto", "-ml", "1", "-sow", "-oj", "-of", base, "-np", "--dtw", "large.v3.turbo", "-mc", "0", "-sns"]);
  const j = (await Bun.file(`${base}.json`).json()) as WhisperJson;
  await Bun.$`rm -f ${w16} ${base}.json`.quiet();
  const words: Transcript["words"] = [];
  for (const seg of j.transcription) {
    const text = seg.text.trim();
    if (!text || /^\[.*\]$/.test(text)) continue;
    const start = seg.offsets.from / 1000;
    const end = Math.max(start + 0.05, seg.offsets.to / 1000);
    // whisper sometimes splits punctuation into its own segment: glue it to the previous word.
    if (/^[.,!?;:…]+$/.test(text) && words.length) {
      words[words.length - 1]!.text += text;
      continue;
    }
    words.push({ text, start: +start.toFixed(3), end: +end.toFixed(3) });
  }
  return { language: j.result?.language ?? "auto", words };
}
