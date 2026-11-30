import type { Asset, CanvasDoc, Comment, ExportRecord, FrameRange, Montage, Project, Provenance, Region, Word } from "./schema";

// ───────────────────────── Render contract (server → Remotion) ─────────────────────────

/** What the Remotion `Timeline` composition needs about an asset: URLs served by the cezane server. */
export type RenderAsset = {
  kind: Asset["kind"];
  url: string; // video (the proxy in the player and `look`, the full-resolution copy in an export), image, or audio
  width?: number; // of the source: the layout does not depend on the file's resolution
  height?: number;
  duration?: number; // seconds
  cutouts?: { start: number; end: number; url: string }[]; // person cutouts of passages of the source (seconds), webm vp9 with alpha
  subject?: SubjectTrack; // where the person is, for text behind them
  footage?: boolean; // imported footage (gets the montage grade); captures and generated images do not
  events?: CaptureEvent[]; // what happened during a screen recording (drives the cursor overlay)
  /** Player only: the sound of the asset (the voice through the montage's voice chain when it is ready) and its loudness. */
  audioUrl?: string;
  voiceUrl?: string;
  loudness?: number; // integrated LUFS of the source
};

/**
 * One interaction of a screen recording: t in seconds of the recording, x/y 0..1 of the frame.
 * A drag goes from (x, y) to (x2, y2) (an iOS scroll); "scroll" is a mouse wheel.
 */
export type CaptureEvent = {
  t: number;
  type: "click" | "drag" | "scroll" | "type" | "press" | "hover" | "goto";
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  label?: string;
};

/**
 * Where the person is in a video, sampled over time (source coordinates, 0..1, top-left origin).
 * Row: [t (s), x, y, w, h (silhouette box), area, faceX, faceY, faceW, faceH, headTop (hair top above
 * the face)]; -1 when absent.
 */
export type SubjectTrack = { fps: number; frames: number[][] };

/** Input props of the `Timeline` composition (and of `Look`). */
export type TimelineProps = {
  montage: Montage;
  assets: Record<string, RenderAsset>;
  /** .cube content of the LUTs the montage uses, by name: the grade is applied live on the GPU. */
  luts?: Record<string, string>;
  /** The player plays the sound itself; renders stay silent (ffmpeg mixes the soundtrack of an export). */
  audio?: boolean;
};

/** GET /api/preview: what the player needs besides the montage (refetched when `ServerState.previewKey` changes). */
export type PreviewProps = Omit<TimelineProps, "montage" | "audio">;

/** Input props of the `Look` composition: several labeled frames in one image, for Claude. */
export type LookItem = { label: string; frame: number; montage?: Montage; region?: Region };
export type LookProps = TimelineProps & { items: LookItem[]; columns?: number };

/**
 * Render worker protocol (packages/remotion/src/worker.ts), JSON lines over stdin/stdout.
 * Request: { id, cmd, args }  Response: { id, ok: true, result } | { id, ok: false, error } | { id, progress }.
 */
export type WorkerRequest =
  | { id: string; cmd: "bundle"; args: { force?: boolean } }
  /** Makes sure Remotion's headless Chrome is there (downloads it the first time; progress 0..1). */
  | { id: string; cmd: "browser"; args: Record<string, never> }
  | {
      id: string;
      cmd: "segment";
      args: { props: TimelineProps; start: number; end: number; out: string };
    }
  | { id: string; cmd: "still"; args: { props: TimelineProps; frame: number; out: string; scale?: number } }
  | { id: string; cmd: "look"; args: { props: LookProps; out: string } }
  | { id: string; cmd: "graphicStill"; args: { component: string; props: Record<string, unknown>; frame: number; out: string } };
export type WorkerResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string }
  | { id: string; progress: number };

// ───────────────────────── Server ↔ UI contract ─────────────────────────

export type Job = {
  id: string;
  projectId?: string; // owner project (jobs share one scheduler across projects)
  montageId?: string; // the reel a render belongs to
  kind: "ingest" | "render" | "generate" | "capture" | "cutout" | "prepare" | "download"; // prepare: a voice through its chain, in the background; download: a video from a link (yt-dlp)
  label: string;
  status: "queued" | "running" | "done" | "error";
  progress: number; // 0..1
  error?: string;
  result?: { assetId?: string; montageId?: string; [k: string]: unknown };
  createdAt: string;
};

export type ClaudeEvent = {
  id: string;
  at: string;
  kind: "start" | "text" | "tool" | "tool_result" | "permission" | "permission_done" | "end" | "error";
  text?: string;
  tool?: string;
  input?: unknown;
  ok?: boolean;
  permissionId?: string;
  costUsd?: number;
  /** permission: the rules "Toujours autoriser" would add (absent: no such choice, e.g. a paid generation). */
  alwaysRules?: string[];
  /** permission: it spends money (paid generation): asks at every level, never "toujours". */
  paid?: boolean;
  /** The reel whose session it belongs to (the Claude tab shows the selected reel's session). */
  montageId?: string;
};

export type ClaudeStatus = {
  running: boolean;
  task?: string;
  startedAt?: string;
  model: string; // the editing sessions
  takesModel: string; // the repeated-takes pass
  montageId?: string; // the reel the running session edits (pinned when it started)
  repairing?: string; // the reel whose failed export the running session repairs (POST /api/export/repair)
  takes?: boolean; // the running session is the repeated-takes pass (the text stays editable)
  conversation?: { startedAt: string; sends: number }; // the selected reel's conversation with Claude, if one is going on
};

export type ServerState = {
  projectId: string; // registry id: /api/p/<projectId>/… targets this project
  dir: string;
  project: Project;
  montage: Montage;
  revision: number; // of the selected reel
  comments: Comment[]; // the selected reel's comments to send or with Claude, plus the canvas ones (handled ones leave the app)
  export?: ExportRecord; // the selected reel's last export
  /** What the last Claude session on the selected reel changed: highlighted on the timeline, undone in one click. */
  session?: SessionChanges;
  /** Changes when the player's assets change (a proxy, a cutout, a voice is ready): refetch GET /api/preview. */
  previewKey: string;
  /** Clips of the selected reel whose sources are being prepared (cutout, proxy, voice): shown as is meanwhile. */
  preparing: string[];
  jobs: Job[];
  claude: ClaudeStatus;
  /** Every reel of the project (the selected one has `active`). `montage` is the selected reel. */
  reels?: ReelSummary[];
};

/** Server-sent events on GET /api/events and GET /api/p/:projectId/events. */
export type ServerEvent =
  | { type: "state"; state: ServerState }
  | { type: "claude"; event: ClaudeEvent }
  | { type: "canvas"; canvasId: string; put: unknown[]; remove: string[] }
  | { type: "files"; projectId: string }; // the project folders changed: refetch GET …/files

// ───────────────────────── Projects (home tab) ─────────────────────────

/** What a Claude session changed on a reel. */
export type SessionChanges = {
  montageId: string;
  fromRevision: number; // before the session: "Annuler la session" goes back there
  toRevision: number;
  changed: FrameRange[]; // passages whose content changed (timeline frames of the current montage)
  comments?: string[]; // the comments the session handled ("Annuler la session" puts them back to send)
  task?: string;
  at: string;
};

/** A reel = a montage of a project. Status and thumbnail come from its export. */
export type ReelSummary = {
  id: string; // montage id
  name: string;
  status: "draft" | "rendering" | "ready" | "error"; // draft: never exported
  lastExport?: { status: ExportRecord["status"]; createdAt: string; durationSeconds: number; upToDate: boolean };
  thumbUrl?: string; // poster of the export, else of the first shot
  videoUrl?: string; // the export
  exportUrl?: string; // the export in Exports/
  active?: boolean; // the project's selected reel (what its unscoped routes and Claude act on)
  claude?: boolean; // Claude is working on this reel now
  frames?: string[]; // up to 3 stills across the reel (asset posters in timeline order, else the export poster)
  comments?: { open: number }; // to send to Claude, or with Claude (handled ones leave the app)
  rushes?: { aroll: number; broll: number }; // distinct media on the main track and on the B-roll tracks
  modifiedAt?: string; // latest change of the reel (montage file, export)
};

export type ProjectSummary = {
  id: string; // stable registry id, used in /api/p/:projectId/…
  name: string;
  path: string; // absolute folder
  location: "projets" | "external" | "demo"; // ~/Cezane/Projets, a folder opened from elsewhere, a repo demo
  missing?: boolean; // the folder is gone (moved or deleted)
  loaded: boolean; // open in the server (watcher, Claude runner)
  isDefault: boolean; // the project of the unscoped /api/… routes
  createdAt?: string;
  modifiedAt: string; // latest change of the project documents
  reels: ReelSummary[];
  assets: number;
  claudeRunning?: boolean;
  jobs?: { running: number; queued: number };
  iconUrl?: string; // icon.png / icon.jpg at the root of the project folder
};

/** Server-sent events on GET /api/projects/events (home tab). */
export type ProjectsEvent =
  | { type: "projects"; projects: ProjectSummary[] }
  // A memory file changed (Claude's tool, or another window): editors showing it reload it.
  | { type: "memory"; scope: "global" | "project"; projectId?: string };

/** Global job scheduler: limits and every job of every project. */
export type SchedulerState = {
  limits: Record<Job["kind"], number>; // global concurrency per kind (capture is always 1)
  perProject: Partial<Record<Job["kind"], number>>; // at most this many per project (render: 1)
  jobs: Job[];
};

// ───────────────────────── Setup (« Préparer Cezane ») ─────────────────────────

/** A download the setup runs (the whisper model, Remotion's headless Chrome). */
export type SetupDownload = { state: "idle" | "running" | "done" | "error"; received: number; total: number; error?: string };

/**
 * One thing Cezane relies on. `need`: required (no editing without it), auto (Cezane fetches it
 * itself when first needed), optional (unlocks one feature, said in `unlocks`).
 */
export type SetupItem = {
  id: "ffmpeg" | "ffprobe" | "whisper" | "model" | "claude" | "renderer" | "codex" | "chrome" | "simulator" | "ytdlp";
  label: string;
  need: "required" | "auto" | "optional";
  ok: boolean;
  detail: string; // version, size, or what is wrong
  unlocks?: string;
  /** Things the setup can download itself (model, renderer). */
  download?: SetupDownload;
};

/** GET /api/setup: every check, and the Terminal commands that fix what is missing (in order). */
export type SetupState = {
  ready: boolean; // every required item is ok
  checkedAt: string;
  items: SetupItem[];
  commands: { label: string; command: string }[];
};

// ───────────────────────── Files (Médias view) ─────────────────────────

export type MediaFolderName = "Rushes" | "Générés" | "Captures" | "Collés" | "Exports";

export type ProjectFile = {
  path: string; // relative to the project, "/"-separated, NFC: "Rushes/plage 2.mov"
  name: string; // "plage 2.mov"
  folder: MediaFolderName; // top folder
  kind: "video" | "image" | "audio" | "other";
  size: number; // bytes
  createdAt: string;
  modifiedAt: string;
  url: string; // the file itself (Range supported): /files/p/<projectId>/<path>
  thumbUrl?: string; // small still (poster of a video, the image, a render poster)
  posterUrl?: string; // larger still for videos
  duration?: number; // seconds
  width?: number;
  height?: number;
  fps?: number;
  assetId?: string; // the asset made from this file (absent: being ingested, duplicate, or not media)
  assetName?: string;
  status?: Asset["status"];
  error?: string;
  duplicateOf?: string; // same content as this asset (stored elsewhere): not imported twice
  provenance?: Provenance;
  /** Generated files: the recipe in plain fields, plus the reference assets it was made from. */
  generated?: { prompt: string; provider: string; model: string; cost?: number; references: { assetId: string; name?: string; path?: string }[] };
  capture?: { source: string; target: string };
  pasted?: { from: "clipboard" | "file" | "link" | "finder"; target: string }; // Collés/: what was pasted, the URL of a link
  export?: { montageId: string; name: string }; // Exports/: the reel it is the export of
  usedIn?: string[]; // montage ids whose current cut uses the asset
};

export type FolderNode = { name: string; path: string; folders: FolderNode[]; files: ProjectFile[] };

/** GET /api/p/:projectId/files */
export type FilesListing = {
  projectId: string;
  root: string; // absolute project folder
  folders: FolderNode[]; // Rushes, Générés, Captures, Exports (always present, maybe empty)
  missing: { assetId: string; name: string; path: string; usedIn: string[] }[]; // deleted from the Finder but still used
};

export type ModelInfo = {
  provider: string; // "codex" | "claude" | "fal" | …
  id: string;
  label: string;
  kind: "image" | "video" | "text" | "audio";
  inputs: "none" | "images" | "text";
  costEur: number; // estimate per run (0 for subscription providers)
  available: boolean;
  note?: string;
};

export type GenerateRequest = {
  provider: string;
  model: string;
  kind: ModelInfo["kind"];
  prompt: string;
  inputs?: string[]; // asset ids
  canvasId?: string;
  shapeId?: string; // generation card that receives the result
  confirmCostEur?: number; // must be >= the estimate for paid providers
};

export type Workflow = { id: string; name: string; createdAt: string; shapes: unknown[]; bindings: unknown[] };

export type GraphicInfo = { name: string; description: string; props: Record<string, string>; defaultDuration: number };

/**
 * HTTP API of `cezane serve` (127.0.0.1:4317). All JSON. One server serves every open project.
 *
 * Projects (global):
 * GET    /api/projects                    ProjectSummary[] (most recently modified first)
 * GET    /api/projects/events             SSE stream of ProjectsEvent (home tab)
 * GET    /api/projects/:id                ProjectSummary
 * POST   /api/projects  {name}            create ~/Cezane/Projets/<name>/ → ProjectSummary
 * POST   /api/projects/open {path, init?} remember an existing folder (init: create cezane.json if absent) → ProjectSummary
 * DELETE /api/projects/:id                forget (close) a project; its folder is left untouched
 * GET    /api/jobs                        SchedulerState (every project)
 * GET    /api/memory[?project=id]         MemoryView: Cezane's memory (~/Cezane/Mémoire.md), or a project's (its Mémoire.md)
 * PUT    /api/memory[?project=id] {consignes, retenu, base?}  → MemoryView (base: what the editor started from; Claude's edits since are merged in)
 * GET    /api/settings/permissions        PermissionsView: what Claude may do without asking (global, ~/Cezane/settings.json)
 * PUT    /api/settings/permissions {level?, categories?}  → PermissionsView (a new level resets the switches to its preset)
 * POST   /api/settings/permissions/rules {rule}           add a rule → PermissionsView
 * DELETE /api/settings/permissions/rules {rule}           remove a rule → PermissionsView
 * GET    /api/setup[?fresh=1]             SetupState: the tools Cezane relies on (fresh: check again now)
 * POST   /api/setup/model                 download the whisper model into ~/Cezane/models → SetupState (progress in later GETs)
 * DELETE /api/setup/model                 cancel that download → SetupState
 * POST   /api/setup/renderer              download Remotion's headless Chrome now (else at the first render) → SetupState
 *
 * Project routes: each one exists as /api/p/:projectId/<route> and, for the default project
 * (the folder given to `cezane serve`), as the unscoped /api/<route>.
 * GET    /api/state                       ServerState
 * GET    /api/events                      SSE stream of ServerEvent
 * GET    /api/claude/log                  ClaudeEvent[]: the selected reel's current editing session, everything Claude did in it
 * POST   /api/claude/send   {commentIds?} send draft comments to Claude (all drafts when omitted)
 * POST   /api/claude/ask    {text, frame?, clipId?}  instruction to Claude, with where the user is (playhead, selected clip)
 * POST   /api/claude/new-conversation    the selected reel's next send starts a new editing session with Claude
 * PUT    /api/claude/models {model?, takesModel?}   the models of the editing sessions and of the repeated-takes pass
 * POST   /api/claude/stop
 * POST   /api/claude/permission/:id {allow, message?, always?}  always: also save the request's alwaysRules
 * POST   /api/comments      {anchor, text, snapshot?: dataURL jpeg}  → Comment (draft)
 * PATCH  /api/comments/:id {text}         the text of a comment not sent yet
 * DELETE /api/comments/:id
 * GET    /api/reels                       ReelSummary[] (the project's montages)
 * POST   /api/reels         {name, select?}  create a reel (empty montage, same format as the selected one) → ReelSummary; selected unless select:false
 * POST   /api/reels/:id/select            make it the project's selected reel → ServerState
 * PATCH  /api/reels/:id     {name}        rename a reel → ReelSummary
 *   Every montage route (state, events, edit, undo, export, preview, comments, claude, mcp) acts on the
 *   selected reel. A Claude session stays on the reel it started on (its MCP URL carries ?reel=<id>).
 * GET    /api/preview                     PreviewProps: the player's assets (proxies, cutouts, voices) and LUTs
 * POST   /api/export                      export the montage into Exports/<reel>.mp4 (over the previous export) → ExportRecord
 * POST   /api/undo                        revert the last montage revision
 * POST   /api/undo-session                go back to the revision before the last Claude session (as a new revision)
 * POST   /api/import        {paths}       import local files → Asset[]
 * POST   /api/upload        multipart "file" fields → Asset[]
 * GET    /api/transcript/:assetId         Transcript | null
 * GET    /api/waveform/:assetId           number[] | null
 * GET    /api/graphics                    GraphicInfo[]
 * GET    /api/canvases                    {id,name}[]
 * POST   /api/canvases      {name}        → CanvasDoc
 * GET    /api/canvas/:id                  CanvasDoc
 * PUT    /api/canvas/:id    {snapshot}
 * GET    /api/models                      ModelInfo[]
 * POST   /api/generate      GenerateRequest → Job (result.assetId when done)
 * GET    /api/workflows                   Workflow[]
 * POST   /api/workflows     {name, shapes, bindings} → Workflow
 * GET    /api/files                       FilesListing (Rushes, Générés, Captures, Exports)
 * POST   /api/reveal        {path? | assetId? | export?}  show in the Finder (`open -R`); nothing = the project folder
 * POST   /api/capture       {target: "web"|"ios", mode?, url?, …} → Job (one capture at a time, all projects)
 *   A failed export has `failure` (missing | interrupted | technical, see RenderFailure):
 * POST   /api/export/remove-clips {assetIds?}  remove the clips using these assets (default: failure.assetIds) from the reel → {removed, revision}
 * POST   /api/export/repair               Claude session on the reel: find and fix the cause, then the reel is exported again → {ok}
 * GET    /api/export/log                  end of the export log (.cezane/exports/<montageId>.log), text/plain
 * POST   /api/mcp[?reel=<id>]             MCP endpoint of the project (Claude), on the selected reel or `reel`; the default project is also on /mcp
 * GET    /files/p/:projectId/<path>       project files (Range supported); /files/project/<path> = default project
 * GET    /files/cache/<hash>/<file>       ingestion derivatives (Range supported, shared by all projects)
 */
export type ApiDoc = never;

export type { Asset, CanvasDoc, Comment, ExportRecord, Montage, Project, Word };
