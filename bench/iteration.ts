#!/usr/bin/env bun
/**
 * Benchmark d'une itération Cezane, rejoué sur un vrai projet (2911 par défaut). Voir bench/README.md.
 *
 * Tout tourne à part : un CEZANE_HOME neuf (~/Cezane/bench/<run>/, cache vide), un serveur sur son
 * propre port, des copies du projet. Le projet source et ~/Cezane ne sont jamais modifiés.
 *
 *   bun bench/iteration.ts --label baseline [--claude-runs 3] [--render-runs 2] [--only render,cut,batch] [--keep]
 */
import { copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";
import type { Asset, ClaudeEvent, Comment, Job, ProjectSummary, ServerEvent, ServerState } from "../packages/core/src/index";

// ───── options ─────
const argv = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : def;
};
const label = opt("label", "run");
const claudeRuns = Number(opt("claude-runs", "3"));
const renderRuns = Number(opt("render-runs", "2"));
const only = new Set(opt("only", "render,cut,batch").split(","));
// chain: the batch in two sends to the same reel (the second resumes the conversation);
// chainfresh: the same, with a new conversation for the second send.
/** A free port unless one is given: other sessions may run their own Cezane servers. */
const port = Number(opt("port", "0")) || freePort();
const keep = argv.includes("--keep");

function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const p = s.port;
  void s.stop(true);
  return p ?? 4391;
}

type Config = {
  source: string;
  montageId: string;
  warmRevision: number;
  renderChain: { rev: number; name: string }[];
  firstCut: { prompt: string };
  batch: { revision: number; comments: string[] };
};
const REPO = resolve(import.meta.dir, "..");
const configName = opt("config", "2911");
const cfg = JSON.parse(readFileSync(join(import.meta.dir, `${configName}.json`), "utf8")) as Config;
const SOURCE = cfg.source.replace(/^~/, homedir());
const pad = (n: number) => String(n).padStart(2, "0");
const started = new Date();
const runId = `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}-${pad(started.getHours())}${pad(started.getMinutes())}-${label}`;
/** `--reuse <dossier>`: a run kept with --keep; its import (cache filled) is reused and not measured again. */
const reuse = opt("reuse", "");
const HOME = reuse ? resolve(reuse) : join(homedir(), "Cezane", "bench", runId);
const PROJETS = join(HOME, "Projets");
const CACHE = join(HOME, "cache");

const secs = (t0: number) => Math.round((Date.now() - t0) / 100) / 10;
const log = (s: string) => console.log(`[${new Date().toTimeString().slice(0, 8)}] ${s}`);
const median = (xs: number[]) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
};

// ───── the bench server ─────
class Server {
  private proc?: ReturnType<typeof Bun.spawn>;
  readonly base = `http://127.0.0.1:${port}`;
  async start() {
    if (await fetch(`${this.base}/api/projects`).then(() => true).catch(() => false)) throw new Error(`le port ${port} est déjà pris`);
    const fd = openSync(join(HOME, "server.log"), "a");
    this.proc = Bun.spawn(["bun", join(REPO, "packages/server/src/cli.ts"), "serve", "--port", String(port)], {
      cwd: REPO,
      // No demo projects: the server would open the checkout's demos and sync (or migrate) them.
      // No repeated-takes pass on its own: it would hold Claude between the measured sessions.
      env: { ...process.env, CEZANE_HOME: HOME, CEZANE_VISION_BIN: visionBin, CEZANE_NO_DEMOS: "1", CEZANE_AUTO_TAKES: "0" },
      stdout: fd,
      stderr: fd,
    });
    for (let i = 0; i < 120; i++) {
      if (await fetch(`${this.base}/api/projects`).then((r) => r.ok).catch(() => false)) return;
      await Bun.sleep(500);
    }
    throw new Error(`le serveur de benchmark ne démarre pas (voir ${join(HOME, "server.log")})`);
  }
  async stop() {
    if (!this.proc) return;
    this.proc.kill("SIGTERM");
    await Promise.race([this.proc.exited, Bun.sleep(20_000)]);
    if (this.proc.exitCode === null) this.proc.kill("SIGKILL");
    this.proc = undefined;
  }
}
const server = new Server();

async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${server.base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  const j = (text ? JSON.parse(text) : {}) as T & { error?: string };
  if (!r.ok) throw new Error(`${path}: ${j.error ?? r.statusText}`);
  return j;
}
const P = (id: string, route: string) => `/api/p/${encodeURIComponent(id)}${route}`;
const getState = (id: string) => api<ServerState>(P(id, "/state"));

/** Calls a Cezane MCP tool like Claude does. */
async function mcp(id: string, name: string, args: Record<string, unknown>) {
  const r = await fetch(`${server.base}${P(id, "/mcp")}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = (await r.json()) as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: { message: string } };
  if (j.error || j.result?.isError) throw new Error(`${name}: ${j.error?.message ?? j.result?.content?.[0]?.text}`);
}

// ───── what happens while we wait: job phases and derived files ─────
type Phase = { kind: Job["kind"]; label: string; start: number; end: number };
const phaseName = (label: string) => label.split(" · ")[0]!.replace(/\s*\d+\/\d+$/, "").trim();

class Watch {
  readonly phases: Phase[] = [];
  readonly milestones: Record<string, number> = {};
  private open = new Map<string, { kind: Job["kind"]; label: string; since: number }>();
  constructor(readonly t0: number) {}
  observe(s: ServerState) {
    const now = Date.now();
    for (const j of s.jobs) {
      const cur = this.open.get(j.id);
      const name = phaseName(j.label);
      const running = j.status === "running";
      if (cur && (!running || cur.label !== name)) this.close1(j.id, now);
      if (running && this.open.get(j.id)?.label !== name) this.open.set(j.id, { kind: j.kind, label: name, since: now });
    }
    for (const id of [...this.open.keys()]) if (!s.jobs.some((j) => j.id === id)) this.close1(id, now);
    for (const a of s.project.assets)
      for (const k of Object.keys(a.derived ?? {})) this.milestones[`${a.name} · ${k}`] ??= Math.round((now - this.t0) / 100) / 10;
  }
  private close1(id: string, now: number) {
    const cur = this.open.get(id)!;
    this.phases.push({ kind: cur.kind, label: cur.label, start: (cur.since - this.t0) / 1000, end: (now - this.t0) / 1000 });
    this.open.delete(id);
  }
  done() {
    for (const id of [...this.open.keys()]) this.close1(id, Date.now());
    const sum: Record<string, number> = {};
    for (const p of this.phases) sum[`${p.kind} · ${p.label}`] = Math.round(((sum[`${p.kind} · ${p.label}`] ?? 0) + p.end - p.start) * 10) / 10;
    return { phases: sum, timeline: this.phases.map((p) => ({ ...p, start: Math.round(p.start * 10) / 10, end: Math.round(p.end * 10) / 10 })), milestones: this.milestones };
  }
}

async function until(id: string, pred: (s: ServerState) => boolean, w?: Watch, timeoutMs = 60 * 60_000): Promise<ServerState> {
  const t0 = Date.now();
  for (;;) {
    const s = await getState(id);
    w?.observe(s);
    if (pred(s)) return s;
    if (Date.now() - t0 > timeoutMs) throw new Error("délai dépassé");
    await Bun.sleep(250);
  }
}

async function segmentsOf(id: string, route: string) {
  const text = await fetch(`${server.base}${P(id, route)}`).then((r) => r.text()).catch(() => "");
  const m = /(\d+)\/(\d+) segments/.exec(text.split("\n").reverse().find((l) => /segments/.test(l)) ?? "");
  return m ? { rendered: Number(m[1]), total: Number(m[2]) } : undefined;
}

// ───── measures ─────
async function measureImport(id: string, files: string[]) {
  const t0 = Date.now();
  const w = new Watch(t0);
  const assets = await api<Asset[]>(P(id, "/import"), { paths: files });
  const s = await until(id, (s) => s.project.assets.length >= assets.length && s.project.assets.every((a) => a.status !== "ingesting"), w);
  return { seconds: secs(t0), ...w.done(), assets: s.project.assets.map((a) => ({ name: a.name, kind: a.kind, status: a.status, error: a.error })) };
}

/** The state as both versions of the code give it: versions (before 2026-11-30) or one export per reel. */
type AnyState = ServerState & { versions?: { id: string; status: string; createdAt: string; renderSeconds?: number; error?: string }[] };
const hasVersions = (s: AnyState) => Array.isArray(s.versions);

/** Nothing left to prepare for the live player (new code): no clip waiting, no preparation job running. */
const previewReady = (s: AnyState) => !hasVersions(s) && (s.preparing?.length ?? 0) === 0 && !s.jobs.some((j) => (j.kind === "cutout" || j.kind === "prepare" || j.kind === "ingest") && (j.status === "running" || j.status === "queued"));

/** New code: the time until the live player has everything for this montage (cutouts on the proxy, voices). */
async function measurePreview(id: string) {
  const t0 = Date.now();
  const w = new Watch(t0);
  await Bun.sleep(400); // the first state read starts the preparation
  await until(id, (s) => previewReady(s as AnyState), w);
  return { seconds: secs(t0), ...w.done() };
}

async function measureRender(id: string, name: string) {
  const t0 = Date.now();
  const w = new Watch(t0);
  const first = (await getState(id)) as AnyState;
  if (hasVersions(first)) {
    const v = await api<{ id: string }>(P(id, "/render"), { summary: name });
    const s = (await until(id, (s) => (s as AnyState).versions!.find((x) => x.id === v.id)?.status !== "rendering", w)) as AnyState;
    const ver = s.versions!.find((x) => x.id === v.id)!;
    return { name, seconds: secs(t0), status: ver.status, error: ver.error, renderSeconds: ver.renderSeconds, segments: await segmentsOf(id, `/versions/${v.id}/log`), ...w.done() };
  }
  const preview = await measurePreview(id);
  const t1 = Date.now();
  await api(P(id, "/export"), {});
  const s = await until(id, (s) => s.export?.status !== "rendering" && Date.parse(s.export?.createdAt ?? "") >= t1 - 1000, w);
  const e = s.export!;
  return { name, seconds: secs(t1), previewSeconds: preview.seconds, status: e.status, error: e.error, renderSeconds: e.renderSeconds, segments: await segmentsOf(id, "/export/log"), ...w.done() };
}

/** One Claude session (first cut or comment batch), then the version the server renders after it. */
async function measureClaude(id: string, dir: string, kick: () => Promise<unknown>) {
  const events: (ClaudeEvent & { t: number })[] = [];
  const denied: string[] = [];
  const ctrl = new AbortController();
  const t0 = Date.now();
  const w = new Watch(t0);
  let ended!: () => void;
  const end = new Promise<void>((r) => (ended = r));
  void (async () => {
    const r = await fetch(`${server.base}${P(id, "/events")}`, { signal: ctrl.signal });
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of r.body!) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, i).replace(/^data: /, "");
        buf = buf.slice(i + 2);
        if (!line.startsWith("{")) continue;
        const e = JSON.parse(line) as ServerEvent;
        if (e.type !== "claude") continue;
        const ev = e.event;
        events.push({ ...ev, t: secs(t0) });
        // Nobody is there to answer a card: refuse it and let Claude go on.
        if (ev.kind === "permission" && ev.permissionId) {
          denied.push(ev.tool ?? "?");
          void api(P(id, `/claude/permission/${ev.permissionId}`), { allow: false, message: "Benchmark : refusé automatiquement, continue sans." }).catch(() => {});
        }
        if (ev.kind === "end" || ev.kind === "error") ended();
      }
    }
  })().catch(() => {});
  const poll = setInterval(() => void getState(id).then((s) => w.observe(s)).catch(() => {}), 500);
  await Bun.sleep(500);
  await kick();
  await Promise.race([end, Bun.sleep(60 * 60_000)]);
  const sessionSeconds = secs(t0);
  clearInterval(poll);
  // Before 2026-11-30 the server renders a version when the session changed the montage; since, the
  // live player shows it as soon as what it needs is prepared (cutouts on the proxy, voices).
  await Bun.sleep(2000);
  let s = (await getState(id)) as AnyState;
  let render: Record<string, unknown> | undefined;
  let watchable: number | undefined;
  if (hasVersions(s)) {
    const v = s.versions!.find((x) => Date.parse(x.createdAt) >= t0 - 1000);
    if (v) {
      s = (await until(id, (s) => (s as AnyState).versions!.find((x) => x.id === v.id)?.status !== "rendering", w)) as AnyState;
      const ver = s.versions!.find((x) => x.id === v.id)!;
      render = { status: ver.status, error: ver.error, renderSeconds: ver.renderSeconds, segments: await segmentsOf(id, `/versions/${v.id}/log`), readyAt: secs(t0) };
      if (ver.status === "ready") watchable = render.readyAt as number;
    }
  } else {
    await until(id, (s) => previewReady(s as AnyState), w);
    watchable = secs(t0);
  }
  ctrl.abort();
  return {
    sessionSeconds,
    /** Sent → the user can watch the result: a ready version before, the live player ready since. */
    watchableSeconds: watchable,
    versionReadySeconds: watchable,
    render,
    denied,
    errors: events.filter((e) => e.kind === "error").map((e) => e.text),
    costUsd: events.find((e) => e.kind === "end")?.costUsd,
    claude: claudeTranscript(dir, t0),
    tools: events.filter((e) => e.kind === "tool").map((e) => ({ t: e.t, tool: e.tool })),
    ...w.done(),
  };
}

/** The input tokens a session read: new, written to the cache and read from it (every turn re-reads the context). */
const tokensRead = (t: Record<string, number>) => (t.input_tokens ?? 0) + (t.cache_creation_input_tokens ?? 0) + (t.cache_read_input_tokens ?? 0);

/** Times from Claude Code's own transcript: model time, time waiting on each tool, turns, tokens. */
function claudeTranscript(dir: string, t0: number) {
  const root = join(homedir(), ".claude", "projects");
  const want = dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
  const d = existsSync(root) ? readdirSync(root).find((n) => n.toLowerCase() === want) : undefined;
  if (!d) return undefined;
  const f = readdirSync(join(root, d))
    .filter((x) => x.endsWith(".jsonl"))
    .map((x) => join(root, d, x))
    .filter((x) => statSync(x).mtimeMs >= t0)
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
    .at(-1);
  if (!f) return undefined;
  type Block = { type?: string; id?: string; name?: string; tool_use_id?: string };
  type Line = { type?: string; timestamp?: string; message?: { id?: string; content?: string | Block[]; usage?: Record<string, number> } };
  let first = NaN;
  let last = NaN;
  const calls = new Map<string, { name: string; start: number }>();
  const spans: { name: string; start: number; end: number }[] = [];
  const usage = new Map<string, Record<string, number>>();
  for (const raw of readFileSync(f, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    let e: Line;
    try {
      e = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    if (!e.timestamp) continue;
    const t = Date.parse(e.timestamp);
    // A resumed conversation (one per reel since 2026-11-30): only the turns of this send.
    if (t < t0 - 1000) continue;
    if (Number.isNaN(first)) first = t;
    last = t;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "assistant") {
      if (e.message?.id && e.message.usage) usage.set(e.message.id, e.message.usage);
      for (const b of content) if (b.type === "tool_use" && b.id) calls.set(b.id, { name: (b.name ?? "?").replace(/^mcp__cezane__/, ""), start: t });
    } else if (e.type === "user") {
      for (const b of content) {
        const c = b.type === "tool_result" && b.tool_use_id ? calls.get(b.tool_use_id) : undefined;
        if (c) spans.push({ ...c, end: t });
      }
    }
  }
  // Waiting time = union of the tool calls (parallel calls count once).
  let wait = 0;
  let edge = -Infinity;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const from = Math.max(s.start, edge);
    if (s.end > from) wait += s.end - from;
    edge = Math.max(edge, s.end);
  }
  const tools: Record<string, { calls: number; seconds: number }> = {};
  for (const s of spans) {
    const x = (tools[s.name] ??= { calls: 0, seconds: 0 });
    x.calls += 1;
    x.seconds = Math.round((x.seconds + (s.end - s.start) / 1000) * 10) / 10;
  }
  const tokens: Record<string, number> = {};
  for (const u of usage.values()) for (const [k, v] of Object.entries(u)) if (typeof v === "number") tokens[k] = (tokens[k] ?? 0) + v;
  const total = (last - first) / 1000;
  return {
    file: f,
    seconds: Math.round(total * 10) / 10,
    toolWaitSeconds: Math.round(wait / 100) / 10,
    modelSeconds: Math.round((total - wait / 1000) * 10) / 10,
    turns: usage.size,
    tools,
    longestWaits: spans
      .map((s) => ({ tool: s.name, seconds: Math.round((s.end - s.start) / 100) / 10 }))
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, 3),
    tokens,
  };
}

// ───── projects: copies of the source at a given revision ─────
type SourceProject = { settings: Record<string, unknown>; assets: Asset[]; montages: { id: string; name: string }[] };
const source = JSON.parse(readFileSync(join(SOURCE, "cezane.json"), "utf8")) as SourceProject;
const sourceComments = JSON.parse(readFileSync(join(SOURCE, "comments.json"), "utf8")) as Comment[];
const historyDir = join(SOURCE, ".cezane/history");

/**
 * A copy of the imported project (same media, same cache) at revision `rev` of the source montage,
 * with the source's asset ids replaced by the imported ones. Built while the server is stopped.
 */
async function buildProject(importDir: string, name: string, rev: number, commentIds: string[] = []) {
  const dir = join(PROJETS, name);
  await $`cp -Rc ${importDir} ${dir}`.quiet(); // APFS clones: no extra disk space
  rmSync(join(dir, ".cezane"), { recursive: true, force: true });
  rmSync(join(dir, "montages"), { recursive: true, force: true });
  for (const d of ["montages", ".cezane/history", ".cezane/versions", ".cezane/renders", ".cezane/comments"]) mkdirSync(join(dir, d), { recursive: true });
  const proj = JSON.parse(readFileSync(join(dir, "cezane.json"), "utf8")) as SourceProject;
  const ids = new Map<string, string>();
  for (const a of source.assets) {
    const b = proj.assets.find((x) => x.hash === a.hash);
    if (!b) throw new Error(`asset absent de l'import : ${a.name}`);
    ids.set(a.id, b.id);
  }
  const map = (text: string) => [...ids].reduce((t, [from, to]) => t.replaceAll(from, to), text);
  const entry = source.montages.find((m) => m.id === cfg.montageId)!;
  proj.montages = [entry];
  proj.settings = { ...proj.settings, claudeModel: source.settings.claudeModel };
  writeFileSync(join(dir, "cezane.json"), JSON.stringify(proj, null, 2));
  for (let r = 0; r <= rev; r++) writeFileSync(join(dir, `.cezane/history/${r}.json`), map(readFileSync(join(historyDir, `${r}.json`), "utf8")));
  writeFileSync(join(dir, `montages/${cfg.montageId}.json`), map(readFileSync(join(historyDir, `${rev}.json`), "utf8")));
  const journal = readFileSync(join(historyDir, "journal.jsonl"), "utf8").split("\n").filter((l) => l.trim() && (JSON.parse(l) as { rev: number }).rev <= rev);
  writeFileSync(join(dir, ".cezane/history/journal.jsonl"), journal.length ? `${map(journal.join("\n"))}\n` : "");
  writeFileSync(join(dir, "versions.json"), "[]");
  // The batch comments as they were when sent: drafts, with only what the user wrote. The source
  // may be in either format: a thread with Claude (before 2026-11-30) or a text and a note.
  const comments = commentIds.map((cid) => {
    const c = JSON.parse(map(JSON.stringify(sourceComments.find((x) => x.id === cid)))) as Record<string, unknown> & { snapshot?: string; thread?: { author: string; text: string }[]; text?: string };
    if (c.snapshot) copyFileSync(join(SOURCE, c.snapshot), join(dir, c.snapshot));
    const { fixedIn: _f, validatedIn: _v, fixedAt: _a, doneAt: _d, note: _n, thread, ...rest } = c;
    const text = thread ? thread.filter((m) => m.author === "user").map((m) => m.text).join("\n") : (c.text ?? "");
    // Both formats, so that the code before 2026-11-30 can be measured too.
    return { ...rest, status: "draft", text, thread: [{ author: "user", text, at: String(c.createdAt ?? "") }] };
  });
  writeFileSync(join(dir, "comments.json"), JSON.stringify(comments, null, 2));
  return dir;
}

/** Reuses the segments and the mixed sound of `from` in `to`, like a later version of one project. */
async function carryRenders(from: string, to: string) {
  for (const d of [".cezane/segments", ".cezane/audio"]) {
    if (!existsSync(join(from, d))) continue;
    mkdirSync(join(to, d), { recursive: true });
    for (const f of readdirSync(join(from, d))) if (!existsSync(join(to, d, f))) await $`cp -c ${join(from, d, f)} ${join(to, d, f)}`.quiet();
  }
}

/** Forgets every person cutout and graded copy: the next use computes them again. */
function resetCutouts() {
  if (!existsSync(CACHE)) return;
  for (const h of readdirSync(CACHE)) {
    const d = join(CACHE, h);
    if (!statSync(d).isDirectory()) continue;
    for (const f of readdirSync(d)) if (/^(cutout|subject|graded)-/.test(f)) rmSync(join(d, f), { force: true });
  }
}

// ───── run ─────
const visionBin = process.env.CEZANE_VISION_BIN ?? join(REPO, "native/vision/.build/release/cezane-vision");
const commit = (await $`git -C ${REPO} rev-parse --short HEAD`.text()).trim();
const dirty = (await $`git -C ${REPO} status --porcelain -- packages native`.text()).trim().length > 0;
const appRunning = (await $`pgrep -f Cezane.app/Contents/MacOS`.nothrow().quiet()).exitCode === 0;
const cpu = (await $`sysctl -n machdep.cpu.brand_string`.text()).trim();
const macos = (await $`sw_vers -productVersion`.text()).trim();

process.on("SIGINT", () => void server.stop().then(() => process.exit(130)));
// A runaway command must not fill the disk: stop everything under 15 GB free.
const diskGuard = setInterval(async () => {
  const out = await $`df -k ${existsSync(HOME) ? HOME : homedir()}`.nothrow().quiet().text();
  const free = Number(out.trim().split("\n").at(-1)?.split(/\s+/)[3]) * 1024;
  if (free > 0 && free < 15 * 2 ** 30) {
    console.error(`Moins de 15 Go libres : benchmark arrêté (voir ${HOME}).`);
    await server.stop();
    process.exit(2);
  }
}, 10_000);
diskGuard.unref();

const results: Record<string, unknown> = {
  label,
  commit,
  dirty,
  date: new Date().toISOString(),
  machine: { cpu, memoryGb: Math.round(totalmem() / 2 ** 30), macos },
  appRunning,
  config: configName,
  runs: { claude: claudeRuns, render: renderRuns },
};
if (appRunning) log("Attention : Cezane.app est ouverte, elle peut fausser les mesures.");
if (reuse) {
  for (const d of readdirSync(PROJETS)) if (d !== "import") rmSync(join(PROJETS, d), { recursive: true, force: true });
} else {
  mkdirSync(PROJETS, { recursive: true });
  symlinkSync(join(homedir(), "Cezane", "models"), join(HOME, "models"));
  if (existsSync(join(homedir(), "Cezane", "settings.json"))) copyFileSync(join(homedir(), "Cezane", "settings.json"), join(HOME, "settings.json"));
}
if (!existsSync(visionBin)) {
  log("Compilation du helper Vision…");
  await $`swift build -c release`.cwd(join(REPO, "native/vision")).quiet();
}

try {
  // 1. Import of the rushes, cache empty.
  await server.start();
  let imp: ProjectSummary;
  if (reuse) {
    const found = (await api<ProjectSummary[]>("/api/projects")).find((x) => x.name === "import" && existsSync(join(x.path, "cezane.json")));
    if (!found) throw new Error(`pas de projet « import » dans ${HOME}`);
    imp = found;
    log(`Import repris de ${HOME} (non mesuré)`);
  } else {
    imp = await api<ProjectSummary>("/api/projects", { name: "import" });
    log(`Import de ${source.assets.length} fichiers, cache vide…`);
    results.import = await measureImport(imp.id, source.assets.map((a) => join(SOURCE, a.file)));
    log(`Import : ${(results.import as { seconds: number }).seconds} s`);
  }
  await server.stop();

  // 2. The copies of the project, built offline.
  const chainRevs = [...new Set(cfg.renderChain.map((s) => s.rev))];
  const plan: { name: string; rev: number; comments?: string[] }[] = [{ name: "warm", rev: cfg.warmRevision }];
  const needsRenders = only.has("render") || only.has("batch") || only.has("chain") || only.has("chainfresh");
  if (needsRenders) for (let k = 1; k <= renderRuns; k++) for (const rev of chainRevs) plan.push({ name: `render${k}-rev${rev}`, rev });
  if (only.has("cut")) for (let k = 1; k <= claudeRuns; k++) plan.push({ name: `cut${k}`, rev: 0 });
  if (only.has("batch")) for (let k = 1; k <= claudeRuns; k++) plan.push({ name: `batch${k}`, rev: cfg.batch.revision, comments: cfg.batch.comments });
  for (const sc of ["chain", "chainfresh"]) if (only.has(sc)) for (let k = 1; k <= claudeRuns; k++) plan.push({ name: `${sc}${k}`, rev: cfg.batch.revision, comments: cfg.batch.comments });
  const dirs = new Map<string, string>();
  for (const p of plan) dirs.set(p.name, await buildProject(imp.path, p.name, p.rev, p.comments));
  await server.start();
  // The registry may hold a path as given or its real path (~/Cezane is ~/cezane on disk): compare real paths.
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p)).normalize("NFC").toLowerCase();
  const byPath = new Map<string, string>();
  for (const x of await api<ProjectSummary[]>("/api/projects")) if (!byPath.has(real(x.path))) byPath.set(real(x.path), x.id);
  const idOf = (name: string) => {
    const id = byPath.get(real(dirs.get(name)!));
    if (!id) throw new Error(`projet inconnu du serveur : ${name}`);
    return id;
  };

  // 3. Warm worker, as in the app: Remotion bundle built, Chrome open.
  log("Préchauffage du moteur de rendu…");
  await mcp(idOf("warm"), "look", { frames: [0] });

  // 4. Renders of the real montage states, the same for every version of the code.
  if (needsRenders) {
    const reps: unknown[] = [];
    for (let k = 1; k <= renderRuns; k++) {
      if (k === 1) resetCutouts();
      const steps: unknown[] = [];
      let prev: string | undefined;
      for (const step of cfg.renderChain) {
        const name = `render${k}-rev${step.rev}`;
        if (prev && prev !== name) await carryRenders(dirs.get(prev)!, dirs.get(name)!);
        log(`Rendu ${k}/${renderRuns} · ${step.name}${k === 1 && !prev ? " (détourage compris)" : ""}…`);
        const r = await measureRender(idOf(name), step.name);
        log(`  ${r.seconds} s, ${r.segments ? `${r.segments.rendered}/${r.segments.total} segments` : r.status}`);
        steps.push({ ...r, cutoutCold: k === 1 && !prev });
        prev = name;
      }
      reps.push(steps);
    }
    results.renders = reps;
  }

  // 5. Claude's first cut, from the empty montage (cutout not computed yet, as on the 29th).
  if (only.has("cut")) {
    const runs: unknown[] = [];
    for (let k = 1; k <= claudeRuns; k++) {
      resetCutouts();
      log(`Premier montage ${k}/${claudeRuns} (Claude)…`);
      const id = idOf(`cut${k}`);
      const r = await measureClaude(id, dirs.get(`cut${k}`)!, () => api(P(id, "/claude/ask"), { text: cfg.firstCut.prompt }));
      log(`  session ${r.sessionSeconds} s, version prête à ${r.versionReadySeconds ?? "—"} s`);
      runs.push(r);
    }
    results.firstCut = runs;
  }

  // 6. The comment batch, from the montage of V2 (its segments and its cutout ready, as on the 29th).
  if (only.has("batch")) {
    const runs: unknown[] = [];
    for (let k = 1; k <= claudeRuns; k++) {
      const name = `batch${k}`;
      const id = idOf(name);
      await carryRenders(dirs.get(`render1-rev${cfg.batch.revision}`)!, dirs.get(name)!);
      await mcp(id, "look", { frames: [0] }); // makes sure the cutout is there, outside the measure
      log(`Lot de commentaires ${k}/${claudeRuns} (Claude)…`);
      const r = await measureClaude(id, dirs.get(name)!, () => api(P(id, "/claude/send"), { commentIds: cfg.batch.comments }));
      log(`  session ${r.sessionSeconds} s, version prête à ${r.versionReadySeconds ?? "—"} s`);
      runs.push(r);
    }
    results.batch = runs;
  }

  // 7. The same batch in two sends to the same reel: the second resumes the reel's conversation
  // (chain) or starts a new one (chainfresh).
  for (const sc of ["chain", "chainfresh"] as const) {
    if (!only.has(sc)) continue;
    const runs: unknown[] = [];
    const half = Math.ceil(cfg.batch.comments.length / 2);
    const parts = [cfg.batch.comments.slice(0, half), cfg.batch.comments.slice(half)];
    for (let k = 1; k <= claudeRuns; k++) {
      const name = `${sc}${k}`;
      const id = idOf(name);
      await carryRenders(dirs.get(`render1-rev${cfg.batch.revision}`)!, dirs.get(name)!);
      await mcp(id, "look", { frames: [0] });
      const sends: unknown[] = [];
      for (const [i, ids] of parts.entries()) {
        if (i > 0 && sc === "chainfresh") await api(P(id, "/claude/new-conversation"), {});
        log(`${sc === "chain" ? "Deux envois, même conversation" : "Deux envois, conversation neuve"} ${k}/${claudeRuns}, envoi ${i + 1} (Claude)…`);
        const r = await measureClaude(id, dirs.get(name)!, () => api(P(id, "/claude/send"), { commentIds: ids }));
        log(`  session ${r.sessionSeconds} s, ${r.claude ? `${tokensRead(r.claude.tokens)} tokens lus` : ""}`);
        sends.push(r);
      }
      runs.push(sends);
    }
    results[sc === "chain" ? "chain" : "chainFresh"] = runs;
  }
} finally {
  await server.stop();
  const outDir = join(import.meta.dir, "results");
  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, `${runId}-${commit}${dirty ? "-dirty" : ""}`);
  writeFileSync(`${base}.json`, JSON.stringify(results, null, 2));
  writeFileSync(`${base}.md`, summary(results));
  console.log(`\n${summary(results)}\nRésultats : ${base}.json`);
  if (!keep && !reuse) rmSync(HOME, { recursive: true, force: true });
  else console.log(`Dossier du benchmark gardé : ${HOME}`);
}

// ───── summary ─────
function summary(r: Record<string, unknown>): string {
  type Render = { name: string; seconds: number; previewSeconds?: number; segments?: { rendered: number; total: number }; phases: Record<string, number>; cutoutCold?: boolean };
  type Claude = Awaited<ReturnType<typeof measureClaude>>;
  const fmt = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 10) / 10} s` : "—");
  const out = [`# Benchmark ${r.label} · ${r.commit}${r.dirty ? " (modifié)" : ""} · ${String(r.date).slice(0, 16)}`, ""];
  if (r.appRunning) out.push("> Cezane.app était ouverte pendant la mesure.", "");
  const imp = r.import as { seconds: number; phases: Record<string, number>; milestones: Record<string, number> } | undefined;
  if (imp) {
    out.push("## Import (cache vide)", "", `Total : **${fmt(imp.seconds)}**`, "", "| Étape | Durée |", "|---|---|");
    for (const [k, v] of Object.entries(imp.phases)) out.push(`| ${k} | ${fmt(v)} |`);
    out.push("");
  }
  const renders = r.renders as Render[][] | undefined;
  if (renders?.length) {
    const live = renders.some((rep) => rep.some((x) => x.previewSeconds !== undefined));
    if (live) {
      out.push("## Lecteur direct prêt (médiane)", "", "| État du montage | Lecteur prêt |", "|---|---|");
      cfg.renderChain.forEach((step, i) => {
        const xs = renders.map((rep) => rep[i]!).filter(Boolean);
        const cold = xs.find((x) => x.cutoutCold);
        const warm = xs.filter((x) => !x.cutoutCold);
        out.push(`| ${step.name} | ${fmt(median((warm.length ? warm : xs).map((x) => x.previewSeconds ?? NaN)))}${cold ? ` (détourage à froid : ${fmt(cold.previewSeconds ?? NaN)})` : ""} |`);
      });
      out.push("");
    }
    out.push(live ? "## Exports (médiane)" : "## Rendus (médiane)", "", "| Version | Durée | Segments | Détail |", "|---|---|---|---|");
    cfg.renderChain.forEach((step, i) => {
      const xs = renders.map((rep) => rep[i]!).filter(Boolean);
      const cold = xs.find((x) => x.cutoutCold);
      const warm = xs.filter((x) => !x.cutoutCold);
      const seg = xs[0]?.segments;
      const detail = Object.entries((warm[0] ?? xs[0])?.phases ?? {}).map(([k, v]) => `${k.replace(/^render · /, "")} ${fmt(v)}`).join(", ");
      out.push(`| ${step.name} | ${fmt(median((warm.length ? warm : xs).map((x) => x.seconds)))}${cold ? ` (avec détourage : ${fmt(cold.seconds)})` : ""} | ${seg ? `${seg.rendered}/${seg.total}` : "—"} | ${detail} |`);
    });
    out.push("");
  }
  for (const [key, title] of [["firstCut", "Premier montage (Claude + rendu)"], ["batch", "Lot de commentaires (Claude + rendu)"]] as const) {
    const xs = r[key] as Claude[] | undefined;
    if (!xs?.length) continue;
    const m = (f: (x: Claude) => number | undefined) => fmt(median(xs.map((x) => f(x) ?? NaN)));
    out.push(`## ${title} — médiane sur ${xs.length}`, "");
    out.push(`- Envoi → montage regardable : **${m((x) => x.watchableSeconds)}**`);
    out.push(`- Session Claude : ${m((x) => x.sessionSeconds)} (réflexion ${m((x) => x.claude?.modelSeconds)}, attente des outils ${m((x) => x.claude?.toolWaitSeconds)})`);
    out.push(`- Après la session : ${m((x) => (x.watchableSeconds !== undefined ? x.watchableSeconds - x.sessionSeconds : undefined))}${xs.some((x) => x.render) ? ` (rendu de la version ${m((x) => x.render?.renderSeconds as number | undefined)})` : ""}`);
    out.push(`- Tours : ${median(xs.map((x) => x.claude?.turns ?? NaN))}, tokens lus : ${median(xs.map((x) => (x.claude ? tokensRead(x.claude.tokens) : NaN)))}, tokens de sortie : ${median(xs.map((x) => x.claude?.tokens.output_tokens ?? NaN))}`);
    const waits = xs.flatMap((x) => x.claude?.longestWaits ?? []).sort((a, b) => b.seconds - a.seconds).slice(0, 3);
    if (waits.length) out.push(`- Plus longues attentes : ${waits.map((w) => `${w.tool} ${fmt(w.seconds)}`).join(", ")}`);
    const denied = xs.flatMap((x) => x.denied);
    if (denied.length) out.push(`- Refusé automatiquement : ${denied.join(", ")}`);
    out.push("");
  }
  for (const [key, title] of [["chain", "Deux envois, même conversation"], ["chainFresh", "Deux envois, conversation neuve au second"]] as const) {
    const runs = r[key] as Claude[][] | undefined;
    if (!runs?.length) continue;
    out.push(`## ${title} — médiane sur ${runs.length}`, "", "| Envoi | Session | Réflexion | Tours | Tokens lus |", "|---|---|---|---|---|");
    for (const i of [0, 1]) {
      const xs = runs.map((x) => x[i]!).filter(Boolean);
      out.push(`| ${i + 1} | ${fmt(median(xs.map((x) => x.sessionSeconds)))} | ${fmt(median(xs.map((x) => x.claude?.modelSeconds ?? NaN)))} | ${median(xs.map((x) => x.claude?.turns ?? NaN))} | ${median(xs.map((x) => (x.claude ? tokensRead(x.claude.tokens) : NaN)))} |`);
    }
    out.push("");
  }
  return out.join("\n");
}
