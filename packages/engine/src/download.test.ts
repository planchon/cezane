import { describe, expect, test } from "bun:test";
import { netscapeCookies } from "./capture";
import { downloadError, ytdlpArgs } from "./download";

describe("a video from a pasted link (yt-dlp)", () => {
  test("only the part asked for, cut exactly, with the cookies of Cezane's Chrome profile", () => {
    const args = ytdlpArgs({ url: "https://www.youtube.com/watch?v=abc", dir: "/tmp/dl", from: 80, to: 95.5, cookies: "/tmp/dl/cookies.txt" });
    expect(args).toContain("--no-playlist");
    expect(args[args.indexOf("--download-sections") + 1]).toBe("*80-95.5");
    expect(args).toContain("--force-keyframes-at-cuts");
    expect(args[args.indexOf("--cookies") + 1]).toBe("/tmp/dl/cookies.txt");
    expect(args[args.indexOf("--merge-output-format") + 1]).toBe("mp4");
    // The URL comes last, after "--": a URL starting with "-" is never read as an option.
    expect(args.slice(-2)).toEqual(["--", "https://www.youtube.com/watch?v=abc"]);
  });

  test("the whole video without from/to; from alone runs to the end", () => {
    expect(ytdlpArgs({ url: "https://x.com/a/status/1", dir: "/tmp/dl" })).not.toContain("--download-sections");
    const tail = ytdlpArgs({ url: "https://x.com/a/status/1", dir: "/tmp/dl", from: 12 });
    expect(tail[tail.indexOf("--download-sections") + 1]).toBe("*12-inf");
    expect(tail).not.toContain("--cookies");
  });

  test("a failure says what Claude can do about it", () => {
    expect(downloadError("WARNING: x\nERROR: [twitter] 123: No video could be found in this tweet\n")).toContain("use `capture`");
    expect(downloadError("ERROR: [Instagram] abc: Requested content is not available, rate-limit reached or login required")).toContain("Se connecter aux sites");
    expect(downloadError("ERROR: [generic] Unable to download webpage: HTTP Error 404")).toBe("[generic] Unable to download webpage: HTTP Error 404");
  });
});

describe("the cookies of Cezane's Chrome profile, for yt-dlp", () => {
  test("Netscape format: subdomains, secure, HttpOnly, session cookies at 0", () => {
    const text = netscapeCookies([
      { name: "auth_token", value: "t0k", domain: ".x.com", path: "/", expires: 1_900_000_000.5, secure: true, httpOnly: true },
      { name: "lang", value: "fr", domain: "www.instagram.com", path: "/", expires: -1, secure: false, httpOnly: false },
    ]);
    const lines = text.trim().split("\n");
    expect(lines[0]).toBe("# Netscape HTTP Cookie File");
    expect(lines[1]!.split("\t")).toEqual(["#HttpOnly_.x.com", "TRUE", "/", "TRUE", "1900000000", "auth_token", "t0k"]);
    expect(lines[2]!.split("\t")).toEqual(["www.instagram.com", "FALSE", "/", "FALSE", "0", "lang", "fr"]);
  });
});
