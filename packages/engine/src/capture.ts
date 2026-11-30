import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import puppeteer, { type Browser, type Cookie, type Page } from "puppeteer-core";
import { CEZANE_HOME, runOk } from "./proc";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/**
 * Cezane's own Chrome profile: the user signs in there once (X, Instagram, LinkedIn…) and web
 * captures see those pages as they do. The user's own Chrome profile can't be driven (Chrome
 * refuses remote debugging on it). Its cookies are exported for yt-dlp after each use.
 */
export const CHROME_PROFILE = join(CEZANE_HOME, "chrome");
export const COOKIES_FILE = join(CHROME_PROFILE, "cookies.txt");

/** The sites the login window opens, one tab each. */
export const LOGIN_SITES = ["https://x.com/login", "https://www.instagram.com/accounts/login/", "https://www.linkedin.com/login"];

function launch(o: { headless: boolean; viewport?: { width: number; height: number; deviceScaleFactor: number } }): Promise<Browser> {
  mkdirSync(CHROME_PROFILE, { recursive: true });
  return puppeteer.launch({
    executablePath: CHROME,
    headless: o.headless,
    userDataDir: CHROME_PROFILE,
    defaultViewport: o.viewport ?? null,
    // Sites (X, Google sign-in) turn away a browser that says it is automated.
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check", ...(o.headless ? ["--hide-scrollbars"] : [])],
  });
}

/** Cookies in the Netscape format yt-dlp reads (`--cookies`). */
export function netscapeCookies(cookies: Pick<Cookie, "name" | "value" | "domain" | "path" | "expires" | "secure" | "httpOnly">[]): string {
  const lines = cookies.map((c) => {
    const domain = `${c.httpOnly ? "#HttpOnly_" : ""}${c.domain}`;
    const expires = c.expires > 0 ? Math.floor(c.expires) : 0;
    return [domain, c.domain.startsWith(".") ? "TRUE" : "FALSE", c.path || "/", c.secure ? "TRUE" : "FALSE", expires, c.name, c.value].join("\t");
  });
  return `# Netscape HTTP Cookie File\n${lines.join("\n")}\n`;
}

/** Writes the profile's cookies for yt-dlp (best effort: a capture never fails for it). */
async function saveCookies(browser: Browser) {
  try {
    const tmp = `${COOKIES_FILE}.tmp`;
    writeFileSync(tmp, netscapeCookies(await browser.cookies()), { mode: 0o600 });
    renameSync(tmp, COOKIES_FILE);
  } catch (e) {
    console.error(`[chrome] cookies: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Opens Cezane's Chrome profile in a window, one tab per site to sign in to. Resolves when the
 * user has closed every tab (or quit Chrome), after the cookies are saved for yt-dlp.
 */
export async function openLoginWindow(sites = LOGIN_SITES): Promise<void> {
  const browser = await launch({ headless: false });
  try {
    const [first] = await browser.pages();
    for (const [i, url] of sites.entries()) {
      const page = i === 0 && first ? first : await browser.newPage();
      void page.goto(url).catch(() => {});
    }
    await new Promise<void>((done) => {
      browser.on("disconnected", () => done());
      // On macOS, Chrome keeps running once its last window is closed: the last tab closed is the end.
      browser.on("targetdestroyed", async () => {
        const pages = await browser.pages().catch(() => []);
        if (!pages.length) done();
      });
    });
    if (browser.connected) await saveCookies(browser);
  } finally {
    if (browser.connected) await browser.close();
  }
}

export type WebAction =
  | { wait: number }
  | { click: string; label?: string } // CSS selector, or text with ::-p-text(...)
  | { type: [string, string] }
  | { scroll: number; ms?: number } // smooth scroll of the window by N px
  | { wheel: number; ms?: number } // mouse-wheel scroll by N px (works in inner containers too)
  | { press: string } // keyboard key, e.g. "Enter", "Meta+K"
  | { write: string } // type text into whatever has focus
  | { goto: string }
  | { hover: string };

/** What happened during a recording, for the cursor overlay. t in seconds, x/y 0..1 of the viewport. */
export type WebEvent = { t: number; type: "click" | "hover" | "type" | "scroll" | "press" | "goto"; x?: number; y?: number; label?: string; dy?: number };

export type WebCaptureOptions = {
  url: string;
  out: string; // .png for a screenshot, .webm/.mp4 for a recording
  width?: number;
  height?: number;
  scale?: number; // device scale factor
  fullPage?: boolean;
  dark?: boolean;
  actions?: WebAction[];
  waitMs?: number;
  element?: string; // screenshot of this element only (CSS selector), e.g. a post: "article"
};

async function smoothScroll(page: Page, px: number, ms: number) {
  await page.evaluate(
    async (px, ms) => {
      const start = window.scrollY;
      const t0 = performance.now();
      await new Promise<void>((done) => {
        const step = (t: number) => {
          const k = Math.min(1, (t - t0) / ms);
          const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
          window.scrollTo(0, start + px * e);
          if (k < 1) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
    },
    px,
    ms,
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Center of an element, 0..1 of the viewport. */
async function centerOf(page: Page, selector: string) {
  const el = await page.waitForSelector(selector, { timeout: 8000 });
  const box = await el!.boundingBox();
  const vp = page.viewport()!;
  return box ? { x: (box.x + box.width / 2) / vp.width, y: (box.y + box.height / 2) / vp.height, px: box.x + box.width / 2, py: box.y + box.height / 2 } : undefined;
}

async function runActions(page: Page, actions: WebAction[], log?: (e: Omit<WebEvent, "t">) => void) {
  for (const a of actions) {
    if ("wait" in a) await sleep(a.wait);
    else if ("click" in a) {
      const c = await centerOf(page, a.click);
      if (c) await page.mouse.move(c.px, c.py, { steps: 8 });
      log?.({ type: "click", x: c?.x, y: c?.y, label: a.label });
      await page.click(a.click);
    } else if ("hover" in a) {
      const c = await centerOf(page, a.hover);
      log?.({ type: "hover", x: c?.x, y: c?.y });
      await page.hover(a.hover);
    } else if ("type" in a) {
      const c = await centerOf(page, a.type[0]);
      log?.({ type: "type", x: c?.x, y: c?.y });
      await page.type(a.type[0], a.type[1], { delay: 70 });
    } else if ("write" in a) {
      log?.({ type: "type", label: a.write });
      await page.keyboard.type(a.write, { delay: 85 });
    } else if ("press" in a) {
      log?.({ type: "press", label: a.press });
      const keys = a.press.split("+") as Parameters<Page["keyboard"]["down"]>[0][];
      for (const k of keys) await page.keyboard.down(k);
      for (const k of keys.reverse()) await page.keyboard.up(k);
    } else if ("scroll" in a) {
      log?.({ type: "scroll", dy: a.scroll });
      await smoothScroll(page, a.scroll, a.ms ?? 1200);
    } else if ("wheel" in a) {
      log?.({ type: "scroll", dy: a.wheel });
      const vp = page.viewport()!;
      await page.mouse.move(vp.width / 2, vp.height * 0.6);
      const steps = Math.max(1, Math.round((a.ms ?? 1500) / 16));
      for (let i = 0; i < steps; i++) {
        // ease in-out over the steps
        const t0 = i / steps;
        const t1 = (i + 1) / steps;
        const e = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
        await page.mouse.wheel({ deltaY: a.wheel * (e(t1) - e(t0)) });
        await sleep(16);
      }
    } else if ("goto" in a) {
      log?.({ type: "goto", label: a.goto });
      await page.goto(a.goto, { waitUntil: "networkidle2" });
    }
  }
}

/** Screenshot or screen recording of a web page in Chrome (SaaS demos). */
export async function captureWeb(o: WebCaptureOptions): Promise<string> {
  mkdirSync(dirname(o.out), { recursive: true });
  const browser = await launch({ headless: true, viewport: { width: o.width ?? 1440, height: o.height ?? 900, deviceScaleFactor: o.scale ?? 2 } });
  try {
    const page = await browser.newPage();
    // Headless Chrome says so in its user agent, and some sites (X) answer with an empty page.
    await page.setUserAgent((await browser.userAgent()).replace("HeadlessChrome", "Chrome"));
    if (o.dark) await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
    // Feeds (X, Instagram) never stop loading: past the timeout, the page is there anyway.
    await page.goto(o.url, { waitUntil: "networkidle2", timeout: 30_000 }).catch((e: Error) => {
      if (e.name !== "TimeoutError") throw e;
    });
    await new Promise((r) => setTimeout(r, o.waitMs ?? 800));
    if (/\.(webm|mp4)$/.test(o.out)) {
      // The recording comes with an event log (clicks, typing, scrolls) for the cursor overlay.
      const rec = await page.screencast({ path: o.out as `${string}.webm`, quality: 20, fps: 30 });
      const t0 = performance.now();
      const events: WebEvent[] = [];
      const log = (e: Omit<WebEvent, "t">) => events.push({ t: +((performance.now() - t0) / 1000).toFixed(3), ...e });
      try {
        await runActions(page, o.actions?.length ? o.actions : [{ wait: 800 }, { wheel: 900, ms: 2500 }, { wait: 800 }], log);
      } finally {
        await rec.stop(); // always, or ffmpeg keeps waiting and the browser never closes
      }
      writeFileSync(eventsPath(o.out), JSON.stringify({ width: o.width ?? 1440, height: o.height ?? 900, events }, null, 1));
    } else {
      if (o.actions) await runActions(page, o.actions);
      if (o.element) {
        const el = await page.waitForSelector(o.element, { timeout: 10_000 }).catch(() => null);
        if (!el) throw new Error(`no element ${o.element} on the page (signed in? the user can sign in from Cezane's Chrome profile)`);
        await el.screenshot({ path: o.out as `${string}.png` });
      } else await page.screenshot({ path: o.out as `${string}.png`, fullPage: o.fullPage ?? false });
    }
    await saveCookies(browser);
    return o.out;
  } finally {
    await browser.close();
  }
}

/** Sidecar of a recording: `capture.webm` → `capture.events.json`. */
export const eventsPath = (video: string) => video.replace(/\.[^.]+$/, ".events.json");

/** Screenshot or recording of the booted iOS simulator. */
export async function captureIos(o: { out: string; device?: string; seconds?: number }): Promise<string> {
  mkdirSync(dirname(o.out), { recursive: true });
  const device = o.device ?? "booted";
  if (o.out.endsWith(".png")) {
    await runOk(["xcrun", "simctl", "io", device, "screenshot", o.out]);
    return o.out;
  }
  const proc = Bun.spawn(["xcrun", "simctl", "io", device, "recordVideo", "--codec=h264", "--force", o.out], { stdout: "ignore", stderr: "pipe" });
  await new Promise((r) => setTimeout(r, (o.seconds ?? 8) * 1000));
  proc.kill("SIGINT");
  await proc.exited;
  return o.out;
}
