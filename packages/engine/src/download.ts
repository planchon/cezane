import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { COOKIES_FILE } from "./capture";
import { FFMPEG, run } from "./proc";

export const YTDLP = Bun.which("yt-dlp") ?? "/opt/homebrew/bin/yt-dlp";

export type DownloadOptions = {
  url: string;
  dir: string; // where the file lands (a temporary folder: the server names and files it)
  from?: number; // seconds: only this part of the video
  to?: number;
  cookies?: string; // Netscape cookies file (Cezane's Chrome profile)
};

/**
 * The yt-dlp command for a video of a post or a page (YouTube, TikTok, Instagram, X…): at most
 * 1080p, H.264 and AAC when the site has them (ingestion makes its proxy quicker), merged into an
 * mp4. With `from`/`to`, only that part is downloaded, cut exactly.
 */
export function ytdlpArgs(o: DownloadOptions): string[] {
  const args = [YTDLP, "--no-playlist", "--no-progress", "--ffmpeg-location", FFMPEG, "-S", "res:1080,vcodec:h264,acodec:m4a", "--merge-output-format", "mp4"];
  if (o.from !== undefined || o.to !== undefined) args.push("--download-sections", `*${o.from ?? 0}-${o.to ?? "inf"}`, "--force-keyframes-at-cuts");
  if (o.cookies) args.push("--cookies", o.cookies);
  args.push("-o", join(o.dir, "%(id)s.%(ext)s"), "--print", "after_move:filepath", "--print", "after_move:title", "--", o.url);
  return args;
}

/** Why yt-dlp failed, in one line, with what Claude can do about it. */
export function downloadError(stderr: string): string {
  const line =
    stderr
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("ERROR:"))
      .at(-1) ?? stderr.trim().split("\n").at(-1) ?? "yt-dlp failed";
  const msg = line.replace(/^ERROR:\s*/, "");
  if (/no video formats|no video could be found|unsupported url/i.test(msg)) return `${msg} — no video here: for a post or a page, use \`capture\` (screenshot, \`element\` for the post only)`;
  if (/log ?in|sign ?in|cookies|private|rate.limit|authenticat/i.test(msg)) return `${msg} — the site wants an account: ask the user to sign in from Cezane's Chrome profile (« Se connecter aux sites »)`;
  return msg;
}

/** Downloads the video of a URL; returns its file and title. */
export async function downloadVideo(o: Omit<DownloadOptions, "cookies">): Promise<{ file: string; title?: string }> {
  if (!existsSync(YTDLP)) throw new Error("yt-dlp is not installed (brew install yt-dlp)");
  mkdirSync(o.dir, { recursive: true });
  // yt-dlp writes the cookie jar back when it ends: it gets its own copy.
  const cookies = existsSync(COOKIES_FILE) ? join(o.dir, "cookies.txt") : undefined;
  if (cookies) copyFileSync(COOKIES_FILE, cookies);
  try {
    const r = await run(ytdlpArgs({ ...o, cookies }));
    if (r.code !== 0) throw new Error(downloadError(r.stderr));
    const [file, title] = r.stdout.trim().split("\n");
    if (!file || !existsSync(file)) throw new Error("yt-dlp gave no file");
    return { file, title: title?.trim() || undefined };
  } finally {
    if (cookies) rmSync(cookies, { force: true });
  }
}
