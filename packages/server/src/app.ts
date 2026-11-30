import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type Anchor,
  type Asset,
  type ClaudeEvent,
  type Comment,
  type CutoutPiece,
  type ExportRecord,
  type FrameRange,
  type GenerateRequest,
  type GraphicClip,
  type Job,
  type MediaClip,
  type Montage,
  type Op,
  type PreviewProps,
  type ReelSummary,
  type ServerEvent,
  type ServerState,
  type SessionChanges,
  type TextAction,
  applyOps,
  behindPlacement,
  busOf,
  changedPassages,
  contentAnchorAt,
  cutoutNeeds,
  cutoutPassages,
  effectiveGrade,
  montageDuration,
  needTimeAt,
  newId,
  overview,
  phrasesText,
  pieceCovering,
  previewFile,
  stableStringify,
  takeGroups,
  takesToSearch,
  textDoc,
  textOps,
  userChangesSince,
} from "@cezane/core";
import {
  cacheDir,
  captionsOps,
  captureIos,
  captureSlug,
  captureWeb,
  codeVersions,
  counterName,
  cutoutPieces,
  cutoutPiece,
  downloadVideo,
  ensureFullRes,
  ensureProxy,
  ensureVoice,
  eventsPath,
  ffmpeg,
  FOLDERS,
  generate as runGenerate,
  ingest,
  lutContents,
  lutHash,
  lutPath,
  nfc,
  openLoginWindow,
  probe,
  promptSlug,
  RenderLog,
  renderAssets,
  renderLog,
  type RenderWorker,
  renderMontage,
  safeFileName,
  subjectTrack,
  sha256,
  sha256File,
  still,
  timelineWords,
  transcriptLines,
  uniqueName,
  WATCHED_FOLDERS,
  type WebAction,
  withRenderLog,
} from "@cezane/engine";
import { ClaudeRunner, newConversationId, TAKES_GUIDE } from "./claude";
import { type MemoryScope, memoryPrompt } from "./memory";
import { cliSettings, decide, describeRequest, type PermissionContext, requestExample, SettingsStore } from "./permissions";
import { checkAssets, classifyFailure, clipsUsing, exportLogPath, missingMessage, readRenderLog, RenderFailureError, repairPrompt, usedAssets } from "./failures";
import { Jobs, type Scheduler } from "./jobs";
import { fileNameFor, folderFor, linkOrCopy, readableName, reelSlug } from "./layout";
import { FolderSync } from "./library";
import { attachmentsDossier, commentDossier, type Dossier } from "./mcp";
import { reelSummaries } from "./reels";
import { type Conversation, now, type ProjectStore } from "./store";
import { FolderWatcher } from "./watcher";

type Listener = (e: ServerEvent) => void;

/**
 * One request to Claude in the reel's conversation: comments, an instruction from the Claude tab
 * (with where the user is looking), or the repair of a failed export. Kept to send it again in a new
 * conversation when the old one cannot be resumed.
 */
/** An editing session with Claude ends after this long without a send. */
const SESSION_GAP_MS = 60 * 60_000;

type Send = { instruction: string; task: string; request?: string; reelId: string; commentIds: string[]; look?: { frame: number; clipId?: string }; attachments?: string[] };
type PermissionWaiter = { resolve: (r: { allow: boolean; message?: string }) => void; always?: { rules: string[]; example?: string } };

/** What a project shares with the others: the HTTP port, the job scheduler, the render worker. */
export type ProjectContext = {
  id: string;
  port: number;
  scheduler: Scheduler;
  worker: RenderWorker;
  watch?: boolean; // follow Rushes/, Générés/, Captures/ (default true)
  onChange?: () => void; // the project summary may have changed (home tab)
  onMemory?: (scope: MemoryScope) => void; // Claude edited a memory file (the home tab's editor reloads it)
  settings?: SettingsStore; // ~/Cezane/settings.json: what Claude may do without asking (shared by every project)
  autoTakes?: boolean; // Claude looks for repeated takes when rushes arrive (default: unless CEZANE_AUTO_TAKES=0)
};

export type CaptureRequest = {
  target: "web" | "ios";
  mode?: "screenshot" | "video";
  url?: string;
  width?: number;
  height?: number;
  fullPage?: boolean;
  seconds?: number;
  actions?: WebAction[];
  element?: string; // web screenshot of this element only (a post: "article")
  name?: string; // file name in Captures/ (default: from the URL, `rewind-codes-01.png`)
};

/** File extension of a pasted image without a name (a clipboard image is "image.png"). */
const IMAGE_EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/heic": ".heic", "image/avif": ".avif" };

/** Everything the HTTP API and the MCP tools act on, for one project. */
export class Cezane {
  /** Command used to show a file in the Finder (tests replace it). */
  static revealCommand = ["open", "-R"];
  readonly id: string;
  readonly jobs: Jobs;
  readonly worker: RenderWorker;
  readonly claude: ClaudeRunner;
  readonly sync: FolderSync;
  readonly settings: SettingsStore;
  watcher?: FolderWatcher;
  private listeners = new Set<Listener>();
  private permissions = new Map<string, PermissionWaiter>();
  private stateTimer?: ReturnType<typeof setTimeout>;
  private offJobs: () => void;
  /** Files the server is writing into the watched folders (NFC, lowercase) → until when to ignore them. */
  private claims = new Map<string, number>();
  /** Files being imported in place right now (lowercase). */
  private importing = new Set<string>();
  private ingests = new Map<string, Promise<Job>>();
  /** The running Claude session: its reel (pinned when it started), the comments it handles, the revision it started from. */
  private session?: { montageId: string; comments: string[]; fromRevision: number; task?: string; repair?: string; takes?: string[]; send?: Send; conversationId?: string };
  /** The activity of each editing session (by conversation id), also kept in .cezane/conversations/<id>.jsonl. */
  private logs = new Map<string, ClaudeEvent[]>();
  /** Events kept in an editing session's history (the others, outside any session, are shown apart). */
  private inSession = new WeakSet<ClaudeEvent>();
  private takesTimer?: ReturnType<typeof setTimeout>;
  private takesTried = new Set<string>(); // reel + sources already given to Claude for repeated takes (no retry loop)

  constructor(
    readonly store: ProjectStore,
    readonly ctx: ProjectContext,
  ) {
    this.id = ctx.id;
    this.worker = ctx.worker;
    this.jobs = new Jobs(ctx.scheduler, ctx.id);
    this.offJobs = ctx.scheduler.listen(ctx.id, () => this.changed());
    this.settings = ctx.settings ?? new SettingsStore();
    this.claude = new ClaudeRunner({
      dir: store.dir,
      mcpUrl: `${this.baseUrl}/api/p/${encodeURIComponent(ctx.id)}/mcp`,
      model: store.project.settings.claudeModel,
      onEvent: (event) => this.onClaudeEvent(event),
      onEnd: (ok, info) => void this.onClaudeEnd(ok, info),
      settings: () => cliSettings(this.settings.permissions(), this.permissionContext()),
    });
    this.sync = new FolderSync(this);
    if (ctx.watch !== false) {
      this.watcher = new FolderWatcher(store.dir, () => void this.sync.sync().catch((e) => console.error(`[watch] ${store.dir}: ${e}`)));
      this.watcher.start();
    }
    this.scheduleTakes(); // rushes already in a reel that Claude has not read yet
  }

  get port() {
    return this.ctx.port;
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Stops the watcher and Claude, cancels the project's jobs (project closed or server stopping). */
  close() {
    clearTimeout(this.prepTimer);
    this.watcher?.stop();
    this.claude.stop();
    this.ctx.scheduler.cancelProject(this.id);
    this.offJobs();
    clearTimeout(this.stateTimer);
    clearTimeout(this.takesTimer);
    this.listeners.clear();
  }

  // ───── the project folders ─────

  /** Path relative to the project ("/"-separated, NFC) when `abs` is inside a watched folder. */
  relInFolders(abs: string): string | undefined {
    const real = (p: string) => {
      try {
        return nfc(realpathSync(p));
      } catch {
        return nfc(resolve(p));
      }
    };
    const r = relative(real(this.store.dir), real(abs));
    if (!r || r.startsWith("..") || isAbsolute(r)) return undefined;
    const rel = r.split(sep).join("/");
    return WATCHED_FOLDERS.some((f) => rel.startsWith(`${f}/`)) ? rel : undefined;
  }

  /** Marks a file the server is about to write, so the watcher does not import it on its own. */
  claim(rel: string, ms = 30_000) {
    this.claims.set(nfc(rel).toLowerCase(), Date.now() + ms);
  }

  /** True while the server itself is writing or importing this file. */
  isBusy(rel: string): boolean {
    const k = nfc(rel).toLowerCase();
    if (this.importing.has(k)) return true;
    const until = this.claims.get(k);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    this.claims.delete(k);
    return false;
  }

  /** Resolves when the asset's ingestion job is over (immediately if none is running). */
  async waitIngest(assetId: string) {
    await this.ingests.get(assetId);
  }

  /**
   * Resolves when the asset has these derived files, or when its ingestion is over (whatever it made).
   * Tools wait for what they need instead of failing: `transcript` for the transcript, `look` for the proxy.
   */
  async waitDerived(assetId: string, need: (a: Asset) => boolean) {
    for (;;) {
      const a = this.store.asset(assetId);
      if (!a || need(a) || !this.ingests.has(assetId)) return;
      await Bun.sleep(200);
    }
  }

  /** Shows a project file in the Finder (`open -R`). Nothing: the project folder itself. */
  reveal(target: { path?: string; assetId?: string; export?: string } = {}): string {
    const s = this.store;
    const fail = (status: number, msg: string) => Object.assign(new Error(msg), { status });
    let rel = target.path ?? "";
    if (target.assetId) {
      const a = s.asset(target.assetId);
      if (!a) throw fail(404, `unknown asset ${target.assetId}`);
      rel = a.file;
    } else if (target.export) {
      const file = s.exports[s.reelOf(target.export)]?.file;
      if (!file) throw fail(404, `no export for ${target.export}`);
      rel = file;
    }
    const root = resolve(s.dir);
    const abs = resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + sep)) throw fail(403, "outside the project");
    if (!existsSync(abs)) throw fail(404, `not found: ${rel}`);
    Bun.spawn([...Cezane.revealCommand, abs], { stdout: "ignore", stderr: "ignore" });
    return abs;
  }

  // ───── events ─────

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  broadcast(e: ServerEvent) {
    for (const l of this.listeners) l(e);
  }
  changed() {
    this.scheduleTakes();
    this.schedulePrepare();
    clearTimeout(this.stateTimer);
    this.stateTimer = setTimeout(() => {
      this.broadcast({ type: "state", state: this.state() });
      this.ctx.onChange?.();
    }, 80);
  }

  /** Claude edited the project's or the global memory. */
  memoryChanged(scope: MemoryScope) {
    this.ctx.onMemory?.(scope);
  }

  changedFiles() {
    this.broadcast({ type: "files", projectId: this.id });
  }

  /** The project as the UI sees it: the selected reel (montage, revision, comments, export) and the list of reels. */
  state(): ServerState {
    const s = this.store;
    const running = this.claude.running;
    const m = s.montage;
    return {
      projectId: this.id,
      dir: s.dir,
      project: s.project,
      montage: m,
      revision: s.revision,
      comments: s.reelComments().filter((c) => c.status !== "done"), // handled ones leave the app (Claude keeps them)
      export: s.exports[s.activeId],
      session: running && this.session?.montageId === s.activeId ? undefined : this.sessionChanges(),
      previewKey: this.previewKey(m),
      preparing: this.preparing(m),
      jobs: this.jobs.list,
      claude: {
        running,
        task: this.claude.task,
        startedAt: this.claude.startedAt,
        model: s.project.settings.claudeModel,
        takesModel: s.project.settings.takesModel ?? s.project.settings.claudeModel,
        montageId: running ? this.session?.montageId : undefined,
        repairing: running ? this.session?.repair : undefined,
        takes: running && this.session?.takes ? true : undefined,
        conversation: ((c) => c && { startedAt: c.startedAt, sends: c.sends })(this.editingSession(s.activeId)),
      },
      reels: this.reels(),
    };
  }

  reels(): ReelSummary[] {
    const s = this.store;
    return reelSummaries({
      projectId: this.id,
      dir: s.dir,
      project: s.project,
      exports: s.exports,
      comments: s.comments,
      montage: (id) => s.montages().find((m) => m.id === id),
      revision: (id) => (s.project.montages.some((m) => m.id === id) ? s.reel(id).revision : undefined),
      activeId: s.activeId,
      claudeOn: this.claude.running ? this.session?.montageId : undefined,
    });
  }

  // ───── reels ─────

  /** Selects the reel the UI, the unscoped routes and new Claude sessions act on. */
  selectReel(id: string) {
    this.store.select(id);
    this.changed();
  }

  createReel(name: string, select = true): ReelSummary {
    const n = name.trim();
    if (!n) throw Object.assign(new Error("name required"), { status: 400 });
    const r = this.store.createReel(n);
    if (select) this.store.select(r.id);
    this.changed();
    return this.reels().find((x) => x.id === r.id)!;
  }

  renameReel(id: string, name: string): ReelSummary {
    const n = name.trim();
    if (!n) throw Object.assign(new Error("name required"), { status: 400 });
    this.store.renameReel(id, n);
    this.changed();
    return this.reels().find((x) => x.id === id)!;
  }

  // ───── import & ingestion ─────

  /**
   * Imports files as assets. A file already in Rushes/, Générés/ or Captures/ is used where it is;
   * any other file is linked (or copied) into the folder of its provenance under a readable name:
   * imports keep their original name ("plage 2.mov" on a collision), captures their name or target.
   * `events`: interaction log of a screen recording (default: `<file>.events.json` next to it).
   */
  async importFiles(paths: string[], provenance?: Asset["provenance"], opts: { wait?: boolean; name?: string; tags?: string[]; events?: string } = {}): Promise<Asset[]> {
    const out: Asset[] = [];
    const waits: Promise<Job>[] = [];
    const s = this.store;
    for (const raw of paths) {
      const src = resolve(raw);
      if (!existsSync(src)) throw new Error(`file not found: ${raw}`);
      const inPlace = this.relInFolders(src);
      const key = inPlace && nfc(inPlace).toLowerCase();
      if (key) this.importing.add(key);
      try {
        const hash = await sha256File(src);
        const twin = () => s.project.assets.find((a) => a.hash === hash);
        if (twin()) {
          out.push(twin()!);
          continue;
        }
        const info = await probe(src);
        if (twin()) {
          out.push(twin()!); // imported meanwhile (watcher, double click)
          continue;
        }
        const kind: Asset["kind"] = info.isImage ? "image" : info.hasVideo ? "video" : "audio";
        const prov: Asset["provenance"] = provenance ?? { type: "import", path: src };
        // A screen recording can come with its interaction log (capture.events.json next to capture.webm).
        const sidecar = opts.events ?? src.replace(/\.[^.]+$/, ".events.json");
        const derived: Asset["derived"] = {};
        if (kind === "video" && existsSync(sidecar)) {
          copyFileSync(sidecar, join(cacheDir(hash), "events.json"));
          derived.events = "events.json";
        }
        let file = inPlace;
        if (!file) {
          const folder = folderFor(prov);
          const dir = s.path(folder);
          mkdirSync(dir, { recursive: true });
          file = `${folder}/${fileNameFor({ name: opts.name ?? basename(src, extname(src)), provenance: prov }, extname(src) || ".bin", dir)}`;
          this.claim(file);
          linkOrCopy(src, s.path(file)); // same volume: a hard link, no extra disk space
        }
        const dest = s.path(file);
        const asset: Asset = {
          id: newId("a"),
          kind,
          name: opts.name ?? basename(src, extname(src)),
          hash,
          file,
          duration: info.duration,
          width: info.width,
          height: info.height,
          fps: info.fps,
          hasAudio: info.hasAudio,
          provenance: prov,
          derived,
          status: "ingesting",
          tags: opts.tags ?? [],
          createdAt: now(),
        };
        s.project.assets.push(asset);
        s.saveProject();
        out.push(asset);
        const job = this.jobs.add("ingest", `Import · ${asset.name}`, async (update) => {
          try {
            // Each derived file is published as soon as it exists: the transcript before the image, the proxy first.
            const patch = await ingest(asset, dest, info, (p, label) => update(p, `${label} · ${asset.name}`), {
              onDerived: (d) => {
                s.updateAsset(asset.id, d);
                this.changed();
              },
            });
            s.updateAsset(asset.id, patch);
          } catch (e) {
            s.updateAsset(asset.id, { status: "error", error: e instanceof Error ? e.message : String(e) });
            throw e;
          }
          return { assetId: asset.id };
        });
        this.ingests.set(asset.id, job);
        void job.then(() => this.ingests.delete(asset.id));
        waits.push(job);
      } finally {
        if (key) this.importing.delete(key);
      }
    }
    this.changed();
    if (out.length) this.changedFiles();
    if (opts.wait) await Promise.all(waits);
    return out.map((a) => s.asset(a.id) ?? a);
  }

  /** Writes uploaded files straight into Rushes/ (original names, " 2" on collisions), then imports them. */
  async importUploads(files: File[]): Promise<Asset[]> {
    const dir = this.store.path(FOLDERS.rushes);
    mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const f of files) {
      const name = uniqueName(dir, f.name || "rush");
      this.claim(`${FOLDERS.rushes}/${name}`);
      await Bun.write(join(dir, name), f);
      paths.push(join(dir, name));
    }
    return this.importFiles(paths);
  }

  /**
   * Captures the iOS simulator or a web page into Captures/ (readable name) and imports it.
   * Captures go through the scheduler: one at a time across all projects (one simulator, one Chrome).
   * The job ends when the file is imported; ingestion runs as its own job (see waitIngest).
   */
  capture(o: CaptureRequest): Promise<Job> {
    const s = this.store;
    if (o.target === "web" && !o.url) return Promise.reject(new Error("url required"));
    const label = `Capture ${o.target === "web" ? o.url : "simulateur"}`;
    return this.jobs.add("capture", label, async () => {
      const mode = o.mode ?? "screenshot";
      const ext = mode === "video" ? (o.target === "web" ? ".webm" : ".mov") : ".png";
      mkdirSync(s.path(".cezane/tmp"), { recursive: true });
      const tmp = s.path(".cezane/tmp", `capture-${newId("c")}${ext}`);
      if (o.target === "web") await captureWeb({ url: o.url!, out: tmp, width: o.width, height: o.height, fullPage: o.fullPage, actions: o.actions, element: o.element });
      else await captureIos({ out: tmp, seconds: o.seconds });
      const target = o.url ?? "simulator";
      const dir = s.path(FOLDERS.captures);
      mkdirSync(dir, { recursive: true });
      const name = readableName(o.name) ? uniqueName(dir, `${safeFileName(o.name)}${ext}`) : counterName(dir, captureSlug(target), ext);
      const rel = `${FOLDERS.captures}/${name}`;
      this.claim(rel);
      renameSync(tmp, s.path(rel));
      const events = eventsPath(tmp);
      const [a] = await this.importFiles([s.path(rel)], { type: "capture", source: o.target, target }, { name: basename(name, ext), events: existsSync(events) ? events : undefined });
      if (existsSync(events)) unlinkSync(events);
      return { assetId: a!.id };
    });
  }

  // ───── pasted: comments and the Claude tab ─────

  /**
   * What the user pasted or dropped into a comment or the Claude tab, as assets in Collés/:
   * uploaded files (a clipboard image) and Finder files by path (hard-linked: no copy).
   */
  async paste(files: File[], paths: string[]): Promise<Asset[]> {
    const s = this.store;
    const dir = s.path(FOLDERS.pasted);
    mkdirSync(dir, { recursive: true });
    const out: Asset[] = [];
    for (const f of files) {
      const raw = f.name || "";
      const ext = extname(raw).toLowerCase() || IMAGE_EXT[f.type] || ".png";
      const stem = basename(raw, extname(raw));
      // A clipboard image is "image.png": it becomes colle-01.png.
      const clipboard = !readableName(stem);
      const name = clipboard ? counterName(dir, "colle", ext) : uniqueName(dir, `${safeFileName(stem)}${ext}`);
      const rel = `${FOLDERS.pasted}/${name}`;
      this.claim(rel);
      await Bun.write(s.path(rel), f);
      const [a] = await this.importFiles([s.path(rel)], { type: "pasted", from: clipboard ? "clipboard" : "file", target: clipboard ? name : raw }, { name: basename(name, ext) });
      // The same image pasted again: the asset already exists, the new copy goes.
      if (a && a.file !== rel) rmSync(s.path(rel), { force: true });
      if (a) out.push(a);
    }
    for (const p of paths) out.push(...(await this.importFiles([p], { type: "pasted", from: "file", target: basename(p) })));
    return out;
  }

  /**
   * Pasted assets nothing needs any more (no comment, montage or canvas uses them): their file in
   * Collés/ and the asset go, once their import is over. Called when a comment not sent yet loses
   * an attachment or is deleted.
   */
  async discardPasted(ids: string[]) {
    const s = this.store;
    if (!ids.length) return;
    await Promise.all(ids.map((id) => this.waitIngest(id)));
    const usage = s.usage();
    const gone = ids.filter((id) => {
      const a = s.asset(id);
      // Only a file of Collés/: one dropped from Rushes/ stays where it is.
      return a?.provenance.type === "pasted" && nfc(a.file).startsWith(`${nfc(FOLDERS.pasted)}/`) && !usage.get(id)?.length && !s.comments.some((c) => c.attachments?.includes(id));
    });
    if (!gone.length) return;
    for (const id of gone) rmSync(s.path(s.asset(id)!.file), { force: true });
    s.moveToTrash(gone);
    this.changed();
    this.changedFiles();
  }

  /**
   * Downloads the video of a link (a post, YouTube, TikTok…) into Collés/ with yt-dlp, only
   * [from, to) seconds when given, with the cookies of Cezane's Chrome profile.
   */
  download(o: { url: string; from?: number; to?: number; name?: string }): Promise<Job> {
    const s = this.store;
    return this.jobs.add("download", `Téléchargement ${o.url}`, async () => {
      const tmp = s.path(".cezane/tmp", `dl-${newId("d")}`);
      try {
        const { file, title } = await downloadVideo({ url: o.url, dir: tmp, from: o.from, to: o.to });
        const [a] = await this.importFiles([file], { type: "pasted", from: "link", target: o.url }, { name: readableName(o.name) ? o.name : title });
        return { assetId: a!.id };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  }

  /**
   * Opens Cezane's Chrome profile so the user signs in to sites (X, Instagram, LinkedIn…). It goes
   * through the capture queue (the profile can only be open once) and ends when the window closes.
   */
  openLogin(): Promise<Job> {
    this.login ??= this.jobs.add("capture", "Connexion aux sites", () => openLoginWindow()).finally(() => (this.login = undefined));
    return this.login;
  }
  private login?: Promise<Job>;

  // ───── the player, preparation, export ─────

  private renderEnv() {
    return { worker: this.worker, projectDir: this.store.dir, assets: this.store.assetMap(), baseUrl: this.baseUrl };
  }

  /** What the segment keys and the session highlights depend on, besides the montage. */
  private segmentCtx(m: Montage) {
    const assets = this.store.assetMap();
    const code = this.codeVersions();
    return {
      assetHash: (id: string) => assets.get(id)?.hash ?? `missing:${id}`,
      componentVersion: code.component,
      renderVersion: code.render,
      cutoutHash: (id: string) => `${assets.get(id)?.hash}:cutout`,
      gradeOf: (c: MediaClip) => {
        const a = assets.get(c.assetId);
        const g = a && effectiveGrade(c, m.settings, a.provenance.type === "import");
        if (!g) return null;
        const path = lutPath(g.lut, this.store.dir);
        return `${path ? lutHash(path) : g.lut}@${g.intensity}:${g.vignette}`;
      },
    };
  }
  private code?: { at: number; v: ReturnType<typeof codeVersions> };
  private codeVersions() {
    if (!this.code || Date.now() - this.code.at > 5000) this.code = { at: Date.now(), v: codeVersions() };
    return this.code.v;
  }

  /** What the player needs besides the montage: proxies, cutout pieces, voices, LUTs. Relative URLs: the app is served by this server. */
  previewProps(reelId = this.store.activeId): PreviewProps {
    const m = this.store.reel(reelId).montage;
    return { assets: renderAssets(m, { assets: this.store.assetMap(), baseUrl: "" }, "preview"), luts: lutContents(m, this.store.dir) };
  }

  /** Changes when the player's assets or LUTs change: the app then fetches the preview props again. */
  private previewKey(m: Montage): string {
    const d = this.store.project.assets.map((a) => [a.id, a.width, a.height, a.derived.proxy, a.derived.normalized, a.derived.audio, a.derived.voices, a.derived.cutouts, a.derived.cutout, a.derived.subject, a.derived.analysis]);
    const luts = [m.settings.grade?.lut, ...m.tracks.flatMap((t) => t.clips.map((c) => (c.type === "media" ? c.grade?.lut : undefined)))].filter((x): x is string => Boolean(x && x !== "none"));
    const lutIds = [...new Set(luts)].map((n) => {
      const p = lutPath(n, this.store.dir);
      return `${n}:${p ? lutHash(p) : "?"}`;
    });
    return sha256(stableStringify({ d, voice: m.audio.voice, lutIds })).slice(0, 16);
  }

  /** Clips whose sources the player does not have yet (proxy, cutout, voice): shown as is meanwhile. */
  private preparing(m: Montage): string[] {
    const out = new Set<string>();
    const preset = m.audio.voice;
    for (const t of m.tracks)
      for (const c of t.clips) {
        if (c.type !== "media") continue;
        const a = this.store.asset(c.assetId);
        if (!a) continue;
        if (a.kind === "video" && !previewFile(a)) out.add(c.id);
        if (preset !== "none" && !t.muted && busOf(t) === "voice" && a.derived.audio && !a.derived.voices?.[preset]) out.add(c.id);
      }
    for (const n of cutoutNeeds(m)) {
      const a = this.store.asset(n.assetId);
      if (a?.kind === "video" && !pieceCovering(cutoutPieces(a), n.start, n.end)) out.add(n.clipId);
    }
    return [...out];
  }

  private prepTimer?: ReturnType<typeof setTimeout>;
  private prepping = new Set<string>();

  /** After a change, or when someone looks at the project: prepares in the background what the player lacks for the selected reel. */
  schedulePrepare() {
    // Coalesced, never pushed back: a client polling the state must not keep it from running.
    if (this.prepTimer) return;
    this.prepTimer = setTimeout(() => {
      this.prepTimer = undefined;
      try {
        this.prepare(this.store.reel().montage);
      } catch (e) {
        console.error(`[prepare] ${this.id}: ${e instanceof Error ? e.message : e}`);
      }
    }, 250);
  }

  /** Proxies missing from old imports, cutouts on the proxy (only the passages the montage shows) and the voice through its chain. */
  private prepare(m: Montage) {
    const s = this.store;
    // Videos imported before proxies existed: the player would decode their 2560 px copy meanwhile.
    for (const a of usedAssets(m, s.project.assets)) {
      if (a.kind !== "video" || a.status !== "ready" || a.derived.proxy) continue;
      const full = s.cachePath(a, a.derived.normalized);
      const src = full && existsSync(full) ? full : s.path(a.file);
      if (!existsSync(src)) continue;
      this.background(`proxy:${a.id}`, "prepare", `Proxy · ${a.name}`, async (update) => {
        const patch = await ensureProxy(a, src, (p) => update(p));
        if (patch.derived?.proxy && s.asset(a.id)) s.updateAsset(a.id, { derived: { proxy: patch.derived.proxy } });
      });
    }
    const preset = m.audio.voice;
    if (preset !== "none")
      for (const a of this.voiceAssets(m))
        if (!a.derived.voices?.[preset])
          this.background(`voice:${a.id}:${preset}`, "prepare", `Voix · ${a.name}`, async (update) => {
            const f = await ensureVoice(a, preset, (p) => update(p));
            const cur = s.asset(a.id);
            if (f && cur) s.updateAsset(a.id, { derived: { voices: { ...(cur.derived.voices ?? {}), [preset]: f } } });
          });
    // The player plays light pieces cut from the proxy: a full-resolution piece (an export's, or the
    // whole-source cutout made before 2026-11-30: 1440 px wide, a keyframe every 4 s) shows meanwhile,
    // but decoding and seeking it stalled the player where text goes behind the person.
    for (const [assetId, needs] of groupBy(cutoutNeeds(m), (n) => n.assetId)) {
      const a = s.asset(assetId);
      if (!a || a.kind !== "video" || !previewFile(a)) continue;
      const missing = needs.filter((n) => !pieceCovering(cutoutPieces(a), n.start, n.end, "proxy"));
      for (const span of cutoutPassages(missing, a.duration))
        this.background(`cutout:${a.id}:${span.start}-${span.end}`, "cutout", `Détourage · ${a.name}`, (update) => this.cutPiece(a.id, span, "proxy", update));
    }
  }

  /** A background job, once per key while it runs. */
  private background(key: string, kind: Job["kind"], label: string, run: (update: (p: number, label?: string) => void) => Promise<void>) {
    if (this.prepping.has(key)) return;
    this.prepping.add(key);
    void this.jobs
      .add(kind, label, async (update) => {
        await run(update);
      })
      .catch((e) => console.error(`[prepare] ${label}: ${e instanceof Error ? e.message : e}`))
      .finally(() => {
        this.prepping.delete(key);
        this.changed();
      });
  }

  /** The assets heard on the voice bus (their sound goes through the voice chain). */
  private voiceAssets(m: Montage): Asset[] {
    const ids = new Set<string>();
    for (const t of m.tracks) if (!t.muted && busOf(t) === "voice") for (const c of t.clips) if (c.type === "media" && !c.muted) ids.add(c.assetId);
    return [...ids].map((id) => this.store.asset(id)).filter((a): a is Asset => Boolean(a?.derived.audio));
  }

  /** Cuts out one passage and records the piece on the asset (pieces it covers are dropped). */
  private async cutPiece(assetId: string, span: { start: number; end: number }, res: CutoutPiece["res"], update: (p: number, label?: string) => void) {
    const a = this.store.asset(assetId);
    if (!a) return;
    const r = await cutoutPiece(a, span, res, (p) => update(p));
    const cur = this.store.asset(assetId)!;
    const kept = (cur.derived.cutouts ?? []).filter((p) => p.file !== r.piece.file && !(p.res === r.piece.res && p.start >= r.piece.start - 1e-3 && p.end <= r.piece.end + 1e-3));
    this.store.updateAsset(assetId, { derived: { cutouts: [...kept, r.piece], subject: r.subject } });
    this.changed();
  }

  /**
   * For `look` and comment snapshots: the cutouts of just the frames shown, at proxy size (Vision on
   * a frame is almost instant), when the montage's passages are not cut out yet.
   */
  async ensureCutoutsAt(m: Montage, frames: number[]) {
    const fps = m.settings.fps;
    for (const n of cutoutNeeds(m)) {
      const a = this.store.asset(n.assetId);
      if (!a || a.kind !== "video" || !previewFile(a)) continue;
      for (const f of frames) {
        if (f < n.from || f >= n.to) continue;
        const t = needTimeAt(n, f, fps);
        if (pieceCovering(cutoutPieces(this.store.asset(a.id)!), t, t + 1 / fps)) continue;
        await this.cutPiece(a.id, { start: t, end: t + 1 / fps }, "proxy", () => {});
      }
    }
  }

  /** An export's cutouts, in full resolution: only the passages the montage shows. */
  private async ensureCutoutsFull(m: Montage, update: (p: number, label?: string) => void) {
    for (const [assetId, needs] of groupBy(cutoutNeeds(m), (n) => n.assetId)) {
      const a = this.store.asset(assetId);
      if (!a || a.kind !== "video") continue;
      const missing = needs.filter((n) => !pieceCovering(cutoutPieces(a), n.start, n.end, "full"));
      for (const span of cutoutPassages(missing, a.duration)) await this.cutPiece(a.id, span, "full", (p) => update(p * 0.3, `Détourage · ${a.name}`));
    }
  }

  /** An export's voices: each voice rush through the montage's chain, once. */
  private async ensureVoices(m: Montage, update: (p: number, label?: string) => void) {
    const preset = m.audio.voice;
    if (preset === "none") return;
    for (const a of this.voiceAssets(m)) {
      if (a.derived.voices?.[preset]) continue;
      const f = await ensureVoice(a, preset, (p) => update(p * 0.1, `Voix · ${a.name}`));
      if (f) this.store.updateAsset(a.id, { derived: { voices: { ...(this.store.asset(a.id)!.derived.voices ?? {}), [preset]: f } } });
    }
  }

  /** An export's full-resolution copies, made the first time from the original files. */
  private async ensureFullRes(m: Montage, update: (p: number, label?: string) => void) {
    const s = this.store;
    for (const a of usedAssets(m, s.project.assets)) {
      if (a.kind !== "video" || a.derived.normalized) continue;
      if (!existsSync(s.path(a.file))) {
        renderLog()?.line(`Copie pleine résolution impossible pour ${a.file} (fichier absent) : l'export utilise la petite copie`);
        continue;
      }
      s.updateAsset(a.id, await ensureFullRes(a, s.path(a.file), (p) => update(p * 0.3, `Pleine résolution · ${a.name}`)));
    }
  }

  /**
   * Exports a reel (the selected one by default) into Exports/<reel>.mp4, over the previous export.
   * Only the segments that changed since then are rendered again.
   */
  exportReel(reelId = this.store.activeId): ExportRecord {
    const s = this.store;
    const reel = s.reel(reelId);
    const prev = s.exports[reel.id];
    if (prev?.status === "rendering") return prev;
    const record: ExportRecord = {
      montageId: reel.id,
      status: "rendering",
      progress: 0,
      revision: reel.revision,
      file: prev?.file,
      poster: prev?.poster,
      durationFrames: montageDuration(reel.montage),
      fps: reel.montage.settings.fps,
      segmentKeys: prev?.segmentKeys ?? [],
      createdAt: now(),
    };
    s.exports[reel.id] = record;
    s.saveExports();
    this.queueExport(record, structuredClone(reel.montage));
    this.changed();
    return record;
  }

  /** The export job: what it prints goes to .cezane/exports/<montageId>.log; a failure is classified and kept. */
  private queueExport(record: ExportRecord, montage: Montage) {
    const s = this.store;
    const log = new RenderLog(exportLogPath(s.dir, record.montageId));
    log.line(`Export · révision ${record.revision} · ${now()}`);
    log.flush();
    const job = this.jobs.add(
      "render",
      "Export",
      (update) =>
        withRenderLog(log, async () => {
          try {
            await this.prepareAssets(montage, update);
            await this.ensureFullRes(montage, update);
            await this.ensureVoices(montage, update);
            await this.ensureCutoutsFull(montage, update);
            mkdirSync(s.path(".cezane/exports"), { recursive: true });
            const tmp = s.path(".cezane/exports", `${record.montageId}.mp4`);
            rmSync(tmp, { force: true });
            const r = await renderMontage(montage, this.renderEnv(), tmp, record.segmentKeys, (p, label) => {
              record.progress = p;
              update(p, `Export · ${label}`);
            });
            mkdirSync(s.path(FOLDERS.exports), { recursive: true });
            const file = `${FOLDERS.exports}/${safeFileName(`${this.reelSlug(montage.id)}.mp4`)}`;
            this.claim(file);
            renameSync(tmp, s.path(file));
            const poster = join(".cezane/exports", `${record.montageId}.jpg`);
            await ffmpeg(["-ss", "0.5", "-i", s.path(file), "-frames:v", "1", "-update", "1", "-vf", "scale=-2:640", "-q:v", "4", s.path(poster)]).catch(() => undefined);
            Object.assign(record, { status: "ready", progress: 1, file, poster, segmentKeys: r.keys, renderSeconds: +r.seconds.toFixed(1), error: undefined, failure: undefined });
            log.line(`Terminé : ${r.rendered}/${r.total} segments en ${r.seconds.toFixed(1)} s`);
            console.log(`[export] ${record.montageId}: ${r.rendered}/${r.total} segments in ${r.seconds.toFixed(1)}s`);
            this.changedFiles();
            return { montageId: record.montageId };
          } catch (e) {
            this.failExport(record, e, montage, log);
            throw e;
          } finally {
            log.flush();
            s.saveExports();
          }
        }),
      { montageId: record.montageId },
    );
    // Cancelled before it started (project closed): this export is not coming.
    void job.then((j) => {
      if (record.status !== "rendering") return;
      this.failExport(record, new RenderFailureError("interrupted", j.error ?? "cancelled"), montage, log);
      log.flush();
      s.saveExports();
      this.changed();
    });
  }

  /**
   * Before an export: waits for the ingestion of the assets it uses, stops at once when a file is
   * gone with its cache (only the user can bring it back), and rebuilds a cache that was cleared
   * from the original file.
   */
  private async prepareAssets(montage: Montage, update: (p: number, label?: string) => void) {
    const s = this.store;
    for (const a of usedAssets(montage, s.project.assets)) if (a.status === "ingesting") await this.waitIngest(a.id);
    const { missing, stale } = checkAssets(montage, s.project.assets, s.dir);
    if (missing.length) {
      for (const a of missing) renderLog()?.line(`Introuvable : ${a.file} (et sa copie en cache ${a.hash})`);
      // Flagged as the watcher does: the Médias view lists them, and the flag drops when the file is back.
      if (missing.some((a) => !a.missing)) {
        for (const a of missing) a.missing = true;
        s.saveProject();
        this.changedFiles();
      }
      throw new RenderFailureError("missing", missingMessage(missing), missing.map((a) => a.id));
    }
    for (const a of stale) {
      renderLog()?.line(`Cache absent pour ${a.file} : reconstruction depuis le fichier`);
      update(0, `Import · ${a.name}`);
      const path = s.path(a.file);
      s.updateAsset(a.id, await ingest(a, path, await probe(path), (p, label) => update(p * 0.2, `${label} · ${a.name}`), { transcribe: false }));
    }
  }

  /** Marks an export failed, with the classified cause (see failures.ts). */
  private failExport(record: ExportRecord, e: unknown, montage: Montage, log: RenderLog) {
    const s = this.store;
    // A cause the export diagnosed itself needs no stack; anything else keeps it (for Claude and for us).
    log.line(`Erreur : ${e instanceof RenderFailureError || !(e instanceof Error) ? String(e instanceof Error ? e.message : e) : (e.stack ?? e.message)}`);
    const missing = e instanceof RenderFailureError ? [] : checkAssets(montage, s.project.assets, s.dir).missing;
    const failure = classifyFailure({ error: e, missing, logTail: log.tail() });
    Object.assign(record, { status: "error", error: failure.message, failure });
    console.error(`[export] ${record.montageId} failed (${failure.kind}): ${failure.message}`);
  }

  private failedExport(reelId: string): ExportRecord {
    const r = this.store.exports[reelId];
    if (!r) throw Object.assign(new Error("no export"), { status: 404 });
    if (r.status !== "error") throw Object.assign(new Error("the export has not failed"), { status: 409 });
    return r;
  }

  /**
   * Removes from the reel's montage the clips that use these assets (default: the files the failed
   * export could not find), as one revision. The UI then offers a new export.
   */
  removeClipsOf(reelId = this.store.activeId, assetIds?: string[]): { removed: number; revision: number } {
    const s = this.store;
    const ids = assetIds?.length ? assetIds : (s.exports[reelId]?.failure?.assetIds ?? []);
    if (!ids.length) throw Object.assign(new Error("no asset to remove"), { status: 400 });
    const reel = s.reel(reelId);
    const clips = clipsUsing(reel.montage, ids);
    if (!clips.length) return { removed: 0, revision: reel.revision };
    const names = ids.map((x) => s.asset(x)?.file.split("/").at(-1) ?? x).join(", ");
    const ops: Op[] = clips.map((c) => ({ op: "remove_clip", id: c.id, ripple: false }));
    const r = reel.edit(ops, "user", `Plans retirés (${names} introuvable)`);
    this.changed();
    return { removed: clips.length, revision: r.revision };
  }

  /** The export log of a reel (its end). */
  exportLog(reelId = this.store.activeId): string {
    return readRenderLog(this.store.dir, reelId) || this.store.exports[reelId]?.failure?.logTail || "";
  }

  /**
   * Asks Claude to repair a failed export: a session on the reel, with the error and the end of the
   * export log. When it ends, the reel is exported again.
   */
  repairWithClaude(reelId = this.store.activeId) {
    const s = this.store;
    const record = this.failedExport(reelId);
    if (this.claude.running || this.session) throw Object.assign(new Error("Claude is already working"), { status: 409 });
    const reel = s.reel(reelId);
    const prompt = repairPrompt({ record, failure: record.failure ?? classifyFailure({ error: record.error ?? "" }), log: readRenderLog(s.dir, reelId, 8000), revisionNow: reel.revision });
    const send: Send = { instruction: prompt, task: "Réparer l'export", request: "Réparer l'export", reelId: reel.id, commentIds: [] };
    this.session = { montageId: reel.id, comments: [], fromRevision: reel.revision, repair: reel.id, task: send.task, send };
    this.startClaude(send);
    this.changed();
  }

  reelSlug(montageId: string): string {
    const s = this.store;
    return reelSlug(s.project.name, s.project.montages.find((m) => m.id === montageId)?.name ?? (s.montage.id === montageId ? s.montage.name : undefined));
  }

  /** Goes back to the revision before the last Claude session (as a new revision); its comments come back to send. */
  undoSession(reelId = this.store.activeId): { revision: number } {
    const s = this.store;
    const ses = s.sessions[reelId];
    if (!ses) throw Object.assign(new Error("no Claude session to undo"), { status: 404 });
    const reel = s.reel(reelId);
    const before = reel.montageAt(ses.fromRevision);
    if (!before) throw Object.assign(new Error(`revision ${ses.fromRevision} is gone`), { status: 404 });
    reel.commit(before, "user", [`undo of Claude's session (revisions ${ses.fromRevision + 1}-${ses.toRevision})`], `undid your whole session (revisions ${ses.fromRevision + 1}-${ses.toRevision}): back to revision ${ses.fromRevision}`);
    for (const c of s.comments)
      if (ses.comments?.includes(c.id) && c.status === "done") {
        c.status = "draft";
        c.doneAt = undefined;
        c.note = undefined;
      }
    s.saveComments();
    delete s.sessions[reelId];
    s.saveSessions();
    this.changed();
    return { revision: reel.revision };
  }

  /** The passages the last Claude session changed, on the current montage (cached per revision). */
  private sessionChanges(): SessionChanges | undefined {
    const s = this.store;
    const ses = s.sessions[s.activeId];
    if (!ses) return undefined;
    const reel = s.reel();
    const key = `${reel.id}@${reel.revision}#${ses.fromRevision}`;
    if (this.changesMemo?.key !== key) {
      const before = reel.montageAt(ses.fromRevision);
      this.changesMemo = { key, changed: before ? changedPassages(before, reel.montage, this.segmentCtx(reel.montage)) : [] };
    }
    return { ...ses, changed: this.changesMemo.changed };
  }
  private changesMemo?: { key: string; changed: FrameRange[] };

  // ───── comments ─────

  addComment(anchor: Anchor, text: string, snapshotDataUrl?: string, attachments?: string[]): Comment {
    const s = this.store;
    if (anchor.kind === "montage") {
      // The comment is made on the montage as it is now (there are no versions): its revision and what is under it.
      const reel = s.reel(s.reelOf(anchor.montageId));
      const m = (anchor.revision !== undefined ? reel.montageAt(anchor.revision) : undefined) ?? reel.montage;
      anchor = { ...anchor, revision: anchor.revision ?? reel.revision, content: anchor.content ?? contentAnchorAt(m, anchor.frame) };
    }
    // Numbers count per reel (#1, #2…); canvas comments have their own count.
    const scope = (a: Anchor) => (a.kind === "canvas" ? "canvas" : s.reelOf(a.montageId));
    const mine = scope(anchor);
    const id = newId("k");
    let snapshot: string | undefined;
    if (snapshotDataUrl?.startsWith("data:image/")) {
      snapshot = join(".cezane/comments", `${id}.jpg`);
      writeFileSync(s.path(snapshot), Buffer.from(snapshotDataUrl.split(",")[1] ?? "", "base64"));
    }
    const c: Comment = {
      id,
      n: s.comments.filter((x) => scope(x.anchor) === mine).reduce((m, x) => Math.max(m, x.n), 0) + 1,
      status: "draft",
      anchor,
      text,
      snapshot,
      attachments: this.knownAssets(attachments),
      createdAt: now(),
    };
    s.comments.push(c);
    s.saveComments();
    this.changed();
    // No capture from the app: the server renders the exact frame of the montage (in the background).
    if (!snapshot && anchor.kind === "montage" && anchor.frame < montageDuration(s.reel(s.reelOf(anchor.montageId)).montage)) void this.renderSnapshot(c).catch((e) => console.error(`[comment] ${c.id} snapshot: ${e instanceof Error ? e.message : e}`));
    return c;
  }

  /** The ids among `ids` that are assets of the project (undefined when none). */
  knownAssets(ids?: string[]): string[] | undefined {
    const known = [...new Set(ids ?? [])].filter((id) => this.store.asset(id));
    return known.length ? known : undefined;
  }

  /** The frame a montage comment points at, rendered as it was when the comment was made. */
  private async renderSnapshot(c: Comment) {
    const s = this.store;
    const a = c.anchor;
    if (a.kind !== "montage") return;
    const reel = s.reel(s.reelOf(a.montageId));
    const m = (a.revision !== undefined ? reel.montageAt(a.revision) : undefined) ?? reel.montage;
    await this.ensureCutoutsAt(m, [a.frame]);
    const rel = join(".cezane/comments", `${c.id}.jpg`);
    await still(m, this.renderEnv(), a.frame, s.path(rel), 0.5);
    c.snapshot = rel;
    s.saveComments();
    this.changed();
  }

  /** A comment by id, or by number (#3) among the reel's comments first (the selected reel by default). */
  comment(id: string, reelId = this.store.activeId): Comment {
    const s = this.store;
    const byNumber = (x: Comment) => `#${x.n}` === id || String(x.n) === id;
    const c = s.comments.find((x) => x.id === id) ?? s.reelComments(reelId).find(byNumber) ?? s.comments.find(byNumber);
    if (!c) throw new Error(`unknown comment ${id}`);
    return c;
  }

  /** The MCP endpoint of this project, pinned to a reel. */
  mcpUrl(reelId: string) {
    return `${this.baseUrl}/api/p/${encodeURIComponent(this.id)}/mcp?reel=${encodeURIComponent(reelId)}`;
  }

  // ───── Claude ─────

  /** Sends review comments to Claude, on the selected reel (the session stays on it if the user switches reels). */
  sendToClaude(ids?: string[]) {
    const s = this.store;
    if (this.claude.running || this.session) throw new Error("Claude is already working");
    const reel = s.reel();
    const batch = ids?.length ? ids.map((i) => this.comment(i)) : s.reelComments(reel.id).filter((c) => c.status === "draft");
    if (!batch.length) throw new Error("no comment to send");
    for (const c of batch) c.status = "sent";
    s.saveComments();
    const task = `${batch.length} commentaire${batch.length > 1 ? "s" : ""}`;
    const list = batch.map((c) => `${c.id} (#${c.n})`).join(", ");
    const request = batch.map((c) => `#${c.n} ${c.text}`).join("\n");
    const send: Send = { instruction: `Handle these review comments on the montage: ${list}. Fix them, then resolve each.`, task, request, reelId: reel.id, commentIds: batch.map((c) => c.id) };
    this.session = { montageId: reel.id, comments: send.commentIds, fromRevision: reel.revision, task, send };
    this.startClaude(send);
    this.changed();
  }

  /**
   * An edit from the Texte panel (cut or put back text, keep a take, "not a repeat"), computed on
   * the current montage and recorded as one revision of the user. Text that comes back is missing
   * from the captions: they are made again, with the same look.
   */
  textAction(a: TextAction): { summary: string[]; revision: number } {
    const reel = this.store.reel();
    if (this.claude.running && this.session?.montageId === reel.id && !this.session.takes) throw Object.assign(new Error("Claude travaille sur ce reel : attends qu'il ait fini"), { status: 409 });
    const s = this.store;
    const { ops, summary } = textOps(reel.montage, s.transcript, s.analysis, a);
    if (!ops.length) throw Object.assign(new Error("rien à changer"), { status: 400 });
    if (ops.some((o) => o.op === "insert_range")) {
      const after = applyOps(reel.montage, ops).montage;
      for (const t of after.tracks) {
        const caps = t.clips.find((c) => c.type === "captions");
        if (caps?.type === "captions") ops.push(...captionsOps(after, s.transcript, { style: caps.style, position: caps.position, y: caps.y, color: caps.color, track: t.id }).ops);
      }
    }
    const r = reel.edit(ops, "user", summary);
    this.changed();
    return r;
  }

  // ───── repeated takes: Claude reads the text of the reel and groups the takes ─────

  /**
   * When a transcribed rush is on the main track of a reel and Claude has not read it yet (and no
   * rush of that reel is still being transcribed), a short session looks for repeated takes. A few
   * seconds after the last change, so that rushes added together are read together.
   */
  private scheduleTakes() {
    if (!(this.ctx.autoTakes ?? process.env.CEZANE_AUTO_TAKES !== "0")) return;
    clearTimeout(this.takesTimer);
    this.takesTimer = setTimeout(() => {
      if (this.claude.running || this.session) return; // checked again when the session ends
      for (const ref of this.store.project.montages) {
        const m = this.store.reel(ref.id).montage;
        const { pending, waiting } = takesToSearch(m, this.store.project.assets);
        const key = `${ref.id}:${pending.sort().join(",")}`;
        if (!pending.length || waiting || this.takesTried.has(key)) continue;
        this.takesTried.add(key);
        try {
          this.findTakes(ref.id);
        } catch (e) {
          console.error("repeated takes:", e);
        }
        return;
      }
    }, 3000);
  }

  /** The sources the repeated-takes pass of this reel reads (or would read now). */
  takesSearched(reelId: string): string[] {
    if (this.session?.takes && this.session.montageId === reelId) return this.session.takes;
    const m = this.store.reel(reelId).montage;
    return [...takesToSearch(m, this.store.project.assets).pending, ...(m.takes?.searched ?? [])];
  }

  /** Starts the repeated-takes pass on a reel: the numbered text in the prompt, the `takes` tool only. */
  findTakes(reelId = this.store.activeId) {
    if (this.claude.running || this.session) throw Object.assign(new Error("Claude travaille déjà : réessaie quand il a fini"), { status: 409 });
    const s = this.store;
    const reel = s.reel(reelId);
    const doc = textDoc(reel.montage, s.transcript, s.analysis);
    if (!doc.words.length) throw Object.assign(new Error("pas de texte dans ce reel"), { status: 400 });
    const name = (id: string) => s.project.assets.find((a) => a.id === id)?.name ?? id;
    const prompt = [
      "Find the repeated takes in this reel. A take can span several phrases; a false start can be a single phrase or part of the next one. Lines said again on purpose (a reminder, a callback at the end) are not takes. Words in ~tildes~ are already cut from the montage: still group them.",
      "",
      phrasesText(doc, name),
      "",
      'Call `takes` once with every group: the takes in order, as phrase numbers or ranges ("3", "4-6"), and a short note in French only when it helps choosing. No repeated takes: call it with groups []. Then stop.',
    ].join("\n");
    const searched = [...new Set(doc.words.map((w) => w.assetId))];
    this.session = { montageId: reel.id, comments: [], fromRevision: reel.revision, task: "Prises en double", takes: searched };
    const set = s.project.settings;
    this.claude.start(prompt, "Prises en double", { model: set.takesModel ?? set.claudeModel, mcpUrl: `${this.mcpUrl(reel.id)}&only=takes,approve`, only: { tools: ["takes"], guide: TAKES_GUIDE } });
    this.changed();
  }

  /**
   * The project summary Claude gets (what `overview` returns): the montage, the assets, the last
   * export, and the repeated takes still to choose.
   */
  projectSummary(reelId: string): string {
    const s = this.store;
    const reel = s.reel(reelId);
    const doc = textDoc(reel.montage, s.transcript, s.analysis);
    const open = takeGroups(doc, reel.montage.takes).filter((g) => g.status === "open" && !g.dismissed).length;
    const takes = open ? `\n\nRepeated takes: ${open} group(s) not chosen yet (\`takes\`). The user picks them in the Texte panel; don't cut them.` : "";
    const placement = (g: GraphicClip) =>
      behindPlacement(reel.montage, g, (id) => {
        const a = s.asset(id);
        const track = a && subjectTrack(a);
        return track && a.width && a.height ? { track, width: a.width, height: a.height } : undefined;
      });
    return overview(s.project, reel.montage, s.exports[reelId], reel.revision, placement) + takes;
  }

  /**
   * The message of a send: the request and where it points (the playhead and the selected clip for
   * an instruction typed in the Claude tab, the comment dossiers). The project is in the
   * conversation already and Claude has the tools to read it again: only the first message of an
   * editing session brings the project summary.
   */
  private message(send: Send, conv: Conversation | undefined, dossier?: string): string {
    const s = this.store;
    const m = s.reel(send.reelId).montage;
    const fps = m.settings.fps;
    const parts = [send.instruction];
    if (send.look) {
      const { frame, clipId } = send.look;
      const clip = clipId ? m.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId) : undefined;
      const words = timelineWords(m, s.transcript).filter((w) => w.end > frame - 2 * fps && w.start < frame + 2 * fps);
      parts.push(
        "",
        `Where the user is: frame ${frame} (${(frame / fps).toFixed(1)}s)${clip ? `, clip ${clip.id} selected (${clip.type === "graphic" ? clip.component : clip.type}${clip.label ? ` "${clip.label}"` : ""})` : ""}. "This", "here" mean that.`,
        ...(words.length ? [`Speech there: ${transcriptLines(words, "f", fps)}`] : []),
      );
    }
    if (dossier) parts.push("", send.commentIds.length ? "Comment dossiers (the same as `comment_context`):" : "Attached by the user (assets in Collés/, images below):", dossier);
    // A new editing session: the project as it is now (the memory, in the system prompt, carries the rest).
    if (!conv) parts.push("", "Project summary (the same as `overview`):", this.projectSummary(send.reelId));
    return parts.join("\n");
  }

  /**
   * The editing session going on with Claude on a reel: its conversation, resumed at each send,
   * until an hour passes without a send (Claude's prompt cache is gone by then: a new session that
   * starts from the summary and the memory costs less than re-reading the old one) or the user
   * starts a new one.
   */
  editingSession(reelId: string): Conversation | undefined {
    const conv = this.store.conversations[reelId];
    return conv && Date.now() - Date.parse(conv.lastAt) < SESSION_GAP_MS ? conv : undefined;
  }

  /** What the user changed on a reel since Claude's last send: `overview` gives it, when Claude reads the state again. */
  userChanges(reelId: string): string[] {
    const conv = this.editingSession(reelId);
    return conv ? userChangesSince(this.store.reel(reelId).journal(), conv.revision) : [];
  }

  /**
   * Starts a send in the reel's conversation (a new one if there is none). The comment dossiers come
   * with the message (their snapshots as one image, each attachment as an image), so Claude starts
   * working at once.
   */
  private startClaude(send: Send) {
    const s = this.store;
    const reel = s.reel(send.reelId);
    const conv = this.editingSession(reel.id);
    const resume = Boolean(conv);
    const start = (dossier?: Dossier) => {
      try {
        const text = this.message(send, conv, dossier?.text);
        const id = conv?.sessionId ?? newConversationId();
        // Before the start: its first event already goes to this session's activity.
        if (this.session) this.session.conversationId = id;
        this.claude.start({ text, images: dossier?.images.length ? dossier.images.map((i) => i.data) : undefined }, send.task, {
          model: s.project.settings.claudeModel,
          mcpUrl: this.mcpUrl(reel.id),
          conversation: { id, resume },
          memory: memoryPrompt(s.dir),
          request: send.request,
        });
        if (!conv) {
          s.conversations[reel.id] = { sessionId: id, startedAt: now(), lastAt: now(), revision: reel.revision, sends: 0 };
          s.saveConversations();
        }
      } catch (e) {
        // Not started: nothing will end this session, release it (its comments go back to the ones to send).
        for (const c of s.comments) if (send.commentIds.includes(c.id) && c.status === "sent") c.status = "draft";
        s.saveComments();
        this.session = undefined;
        this.changed();
        throw e;
      }
    };
    if (!send.commentIds.length && !send.attachments?.length) return start();
    // Reserved now (the UI shows Claude working); the dossier images take ffmpeg calls.
    void (send.commentIds.length ? commentDossier(this, send.reelId, send.commentIds) : attachmentsDossier(this, send.attachments!))
      .catch((e) => {
        console.error(`[claude] dossier: ${e instanceof Error ? e.message : e}`);
        return undefined;
      })
      .then((d) => {
        try {
          start(d);
        } catch (e) {
          console.error(`[claude] ${e instanceof Error ? e.message : e}`);
        }
      });
  }

  /** An instruction typed in the Claude tab, with where the user is in the montage (playhead, selected clip). */
  ask(text: string, look?: { frame: number; clipId?: string }, attachments?: string[]) {
    if (this.claude.running || this.session) throw new Error("Claude is already working");
    const reel = this.store.reel();
    const task = text.slice(0, 80);
    const send: Send = { instruction: text, task, request: text, reelId: reel.id, commentIds: [], look, attachments: this.knownAssets(attachments) };
    this.session = { montageId: reel.id, comments: [], fromRevision: reel.revision, task, send };
    this.startClaude(send);
    this.changed();
  }

  /**
   * Claude's activity: tagged with the reel of the running session, kept in that editing session's
   * history (on disk too, so the Claude tab shows the whole session after a restart), and sent to the app.
   */
  private onClaudeEvent(ev: ClaudeEvent) {
    if (this.session) ev.montageId = this.session.montageId;
    const id = this.session?.conversationId;
    if (id) {
      this.sessionLog(id).push(ev);
      this.inSession.add(ev);
      try {
        mkdirSync(this.store.path(".cezane/conversations"), { recursive: true });
        appendFileSync(this.store.path(".cezane/conversations", `${id}.jsonl`), `${JSON.stringify(ev)}\n`);
      } catch (e) {
        console.error(`[claude] activity of ${id}: ${e instanceof Error ? e.message : e}`);
      }
    }
    this.broadcast({ type: "claude", event: ev });
  }

  private sessionLog(id: string): ClaudeEvent[] {
    let log = this.logs.get(id);
    if (!log) {
      const file = this.store.path(".cezane/conversations", `${id}.jsonl`);
      log = existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .flatMap((l) => {
              try {
                return [JSON.parse(l) as ClaudeEvent];
              } catch {
                return [];
              }
            })
        : [];
      this.logs.set(id, log);
    }
    return log;
  }

  /**
   * What the Claude tab shows for a reel: everything in its current editing session, plus what
   * runs outside a session (the repeated-takes pass, a paid generation waiting for its card).
   */
  claudeLog(reelId = this.store.activeId): ClaudeEvent[] {
    const conv = this.editingSession(reelId);
    const log = conv ? this.sessionLog(conv.sessionId) : [];
    const ids = new Set(log.map((e) => e.id));
    const loose = this.claude.events.filter((e) => !this.inSession.has(e) && !ids.has(e.id) && (!e.montageId || e.montageId === reelId));
    return loose.length ? [...log, ...loose].sort((a, b) => a.at.localeCompare(b.at)) : log;
  }

  /** The models of the editing sessions and of the repeated-takes pass (aliases: opus, sonnet, haiku). */
  setModels(m: { model?: string; takesModel?: string }) {
    const set = this.store.project.settings;
    if (m.model?.trim()) set.claudeModel = m.model.trim();
    if (m.takesModel !== undefined) set.takesModel = m.takesModel.trim() || undefined;
    this.store.saveProject();
    this.changed();
  }

  /** The editing session with Claude on this reel ends: the next send starts a new conversation (the memory carries over). */
  newConversation(reelId = this.store.activeId) {
    if (this.claude.running && this.session?.montageId === reelId) throw Object.assign(new Error("Claude travaille sur ce reel"), { status: 409 });
    delete this.store.conversations[reelId];
    this.store.saveConversations();
    this.changed();
  }

  private async onClaudeEnd(ok: boolean, info?: { lostConversation?: boolean }) {
    const s = this.store;
    // The conversation to resume is gone (Claude Code's history was cleared): the same send, in a new one.
    if (info?.lostConversation && this.session?.send) {
      console.warn(`[claude] conversation of ${this.session.montageId} not found: starting a new one`);
      delete s.conversations[this.session.montageId];
      s.saveConversations();
      try {
        return this.startClaude(this.session.send);
      } catch (e) {
        console.error(`[claude] ${e instanceof Error ? e.message : e}`);
      }
    }
    // Cards still waiting belong to the session that just ended: close them so they leave the UI.
    for (const id of [...this.permissions.keys()]) this.answerPermission(id, false, "session terminée");
    const session = this.session;
    this.session = undefined;
    const reel = session && s.project.montages.some((m) => m.id === session.montageId) ? s.reel(session.montageId) : undefined;
    // Comments Claude did not resolve: handled when the session went through, back to send otherwise.
    for (const id of session?.comments ?? []) {
      const c = s.comments.find((x) => x.id === id);
      if (!c) continue;
      if (c.status === "sent") c.status = ok ? "done" : "draft";
      if (c.status === "done" && reel) c.doneAt = reel.revision;
    }
    s.saveComments();
    if (session?.send && reel) {
      const conv = s.conversations[reel.id];
      if (conv) {
        Object.assign(conv, { lastAt: now(), revision: reel.revision, sends: conv.sends + 1 });
        s.saveConversations();
      }
    }
    // No render: the player shows the montage as it is. What the session changed is kept, to be
    // highlighted on the timeline and undone in one click (not the repeated-takes pass: it only
    // groups takes, the montage does not change).
    if (session && !session.takes && reel && reel.revision !== session.fromRevision) {
      s.sessions[reel.id] = { montageId: reel.id, fromRevision: session.fromRevision, toRevision: reel.revision, changed: [], comments: session.comments, task: session.task, at: now() };
      s.saveSessions();
    }
    // A repair: the reel is exported again (whether Claude changed the montage or not).
    if (ok && session?.repair && reel && s.exports[reel.id]?.status !== "rendering") this.exportReel(reel.id);
    this.changed();
  }

  permissionContext(): PermissionContext {
    return this.settings.context(this.store.dir);
  }

  /**
   * What Claude Code asks about (the `approve` MCP tool): allowed at once when the settings cover it
   * (the CLI rules should have, or a rule was added during the session), else a card in the UI.
   */
  async approve(tool: string, input: Record<string, unknown>): Promise<{ allow: boolean; message?: string }> {
    const ctx = this.permissionContext();
    const d = decide(this.settings.permissions(), ctx, tool, input);
    if (d.allow) {
      console.log(`[approve] ${this.id}: ${tool} allowed (${d.why})`);
      return { allow: true };
    }
    return this.requestPermission(describeRequest(tool, input, ctx), tool, input, { paid: d.paid, alwaysRules: d.alwaysRules, example: requestExample(tool, input, ctx) });
  }

  /**
   * Permission requests (Claude's tools, paid generations) wait for the user in the UI. `alwaysRules`:
   * what "Toujours autoriser" saves; never offered for spending (`paid`).
   */
  requestPermission(text: string, tool: string, input: unknown, opts: { paid?: boolean; alwaysRules?: string[]; example?: string } = {}): Promise<{ allow: boolean; message?: string }> {
    const permissionId = newId("p");
    const alwaysRules = !opts.paid && opts.alwaysRules?.length ? opts.alwaysRules : undefined;
    const ev: ClaudeEvent = { id: newId("e"), at: now(), kind: "permission", permissionId, tool, input, text, ...(alwaysRules ? { alwaysRules } : {}), ...(opts.paid ? { paid: true } : {}) };
    this.claude.events.push(ev);
    this.onClaudeEvent(ev);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answerPermission(permissionId, false, "no answer from the user"), 10 * 60_000);
      this.permissions.set(permissionId, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        always: alwaysRules && { rules: alwaysRules, example: opts.example },
      });
    });
  }

  /** `always`: also save the request's rules ("Toujours autoriser"; ignored for spending). */
  answerPermission(id: string, allow: boolean, message?: string, always = false) {
    const w = this.permissions.get(id);
    if (!w) return false;
    this.permissions.delete(id);
    if (allow && always && w.always) {
      this.settings.addRules(w.always.rules, w.always.example);
      message ??= `Toujours autorisé : ${w.always.rules.join(", ")}`;
    }
    w.resolve({ allow, message });
    const ev: ClaudeEvent = { id: newId("e"), at: now(), kind: "permission_done", permissionId: id, ok: allow, text: message };
    this.claude.events.push(ev);
    this.onClaudeEvent(ev);
    return true;
  }

  // ───── generation ─────

  async generate(req: GenerateRequest, opts: { askPermission?: boolean } = {}): Promise<Job> {
    const s = this.store;
    const { listModels } = await import("@cezane/engine");
    const model = (await listModels()).find((m) => m.provider === req.provider && m.id === req.model);
    if (!model) throw new Error(`unknown model ${req.provider}/${req.model}`);
    if (!model.available) throw new Error(`${model.label} unavailable: ${model.note ?? ""}`);
    if (model.costEur > 0) {
      const left = s.project.settings.budgetEur - s.project.settings.spentEur;
      if (model.costEur > left) throw new Error(`budget exceeded: ${model.costEur}€ needed, ${left.toFixed(2)}€ left`);
      if (opts.askPermission) {
        const r = await this.requestPermission(`Générer avec ${model.label} pour ~${model.costEur.toFixed(2)} € ?`, "generate", req, { paid: true });
        if (!r.allow) throw new Error(`refused by the user${r.message ? `: ${r.message}` : ""}`);
      } else if ((req.confirmCostEur ?? -1) < model.costEur) throw new Error(`confirm the cost (${model.costEur} €) first`);
    }
    const inputPaths = (req.inputs ?? []).map((id) => {
      const a = s.asset(id);
      const p = a && (s.cachePath(a, a.derived.normalized ?? previewFile(a)) ?? s.path(a.file));
      if (!p) throw new Error(`unknown input asset ${id}`);
      return a.kind === "video" ? (s.cachePath(a, a.derived.poster) ?? p) : p;
    });
    return this.jobs.add("generate", `${model.label} · ${req.prompt.slice(0, 40)}`, async (update, signal) => {
      const workDir = s.path(".cezane/generate", newId("g"));
      mkdirSync(workDir, { recursive: true });
      // The result lands straight in Générés/ as `<prompt-slug>-01.png`.
      const dest = { dir: s.path(FOLDERS.generated), slug: promptSlug(req.prompt), claim: (name: string) => this.claim(`${FOLDERS.generated}/${name}`) };
      const out = await runGenerate({ ...req, inputPaths, workDir, out: dest }, (p) => update(p), signal).finally(() => rmSync(workDir, { recursive: true, force: true }));
      s.project.settings.spentEur = +(s.project.settings.spentEur + out.costEur).toFixed(4);
      s.saveProject();
      if (out.text !== undefined) return { text: out.text };
      const [asset] = await this.importFiles(
        [out.file!],
        { type: "generated", provider: out.provider, model: out.model, prompt: req.prompt, inputs: req.inputs ?? [], settings: {}, cost: out.costEur },
        { wait: true, name: req.prompt.slice(0, 40) },
      );
      return { assetId: asset!.id };
    });
  }
}

/** Groups items by a key, in their order. */
function groupBy<T>(items: T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of items) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
}
