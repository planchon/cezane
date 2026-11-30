import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeEvent } from "@cezane/core";
import { newId } from "@cezane/core";

export const TOOL_NAMES = [
  "overview",
  "clips",
  "assets",
  "transcript",
  "fix_words",
  "takes",
  "look",
  "comment_context",
  "edit",
  "cut_silences",
  "green_screen",
  "captions",
  "audio_cleanup",
  "graphics",
  "import",
  "capture",
  "generate",
  "canvas",
  "render",
  "resolve",
  "memory",
] as const;

/**
 * Claude Code's own tools a session may use (the permission settings cover them). The others
 * (agents, tasks, notebooks…) cost ~50 000 tokens of definitions at every turn: they are not loaded.
 */
export const BUILTIN_TOOLS = ["Bash", "Read", "Edit", "MultiEdit", "Write", "Glob", "Grep", "WebFetch", "WebSearch"];

const GUIDE = `You are the editor inside Cezane, a local video editing tool. The project is a declarative montage you change ONLY through the cezane MCP tools; the user watches it live in the app as you edit.
Rules:
- One conversation per editing session on a reel: the user's requests (comments, instructions) come here one after the other. The first message holds the project summary (what \`overview\` returns); each message holds the request and where it points (the playhead and selected clip, or the comment dossiers: what \`comment_context\` returns). The user edits too between messages (and can undo your work): call \`overview\` when you need the current state, it also lists what the user changed since your last message. \`clips\` gives clips in full (the summary cuts long graphic props): read a clip before changing what you cannot see. \`assets\` lists every asset of the project (the summary only has the montage's). Times are frames at the montage fps (in the summary) unless a field says seconds.
- Comments: fix them with as few \`edit\` batches as possible, then \`resolve\` each one with a one-line note of what you changed. The user does not answer notes: when a comment is ambiguous, pick the most likely reading and say so in the note. If you cannot do it (refused, impossible), \`resolve\` it with done:false and the reason: it goes back to the user.
- Memory: the next editing session starts from the project summary and your memory, not from this conversation; the user reads and edits it on Cezane's home. Global is for every video, project for this project. kind consigne: what the user asked you to remember or stated as a rule; follow them first, remove or change one only when they ask. kind retenu: what you inferred yourself (a taste or a dislike seen in their requests; the audience, people, brand, tone) and, in the project, for each reel, lines starting with its name: the direction the user gave, choices settled, what is left to do. When the user tells you to remember something (« retiens », « save in memory »): a consigne in the project, with scope both when it is a lasting rule worth applying to every video (a taste, a mistake not to repeat, how they want to work). Keep retenu current in a few words at the end of a request that settled something; remove what is outdated. Not what the montage already shows, not a log of what you did.
- What the user pastes: a comment or an instruction can carry attachments (images, videos, files the user pasted or dropped in: assets in Collés/, their images come with the message) and links in its text. Do what the user says with them: put an attachment in the montage like any asset, or only take it as a reference. A link: \`import\` with url (from/to in seconds for a part) downloads its video into Collés/; \`capture\` takes a screenshot of a page or a post (\`element\` for the post alone, "article" on X). Sites that need an account go through Cezane's Chrome profile: on a login wall or a download that asks for an account, resolve with done:false and ask the user to sign in (« Se connecter aux sites » in the Claude tab).
- An asset still being imported has its transcript before its image: start from the text; \`look\` waits for the image by itself.
- A word the transcription misheard (in the captions or the text): \`fix_words\` corrects it in the transcript, so captions made again keep it. Never rewrite caption words for that.
- Use deterministic tools when they fit: cut_silences, captions, audio_cleanup. Use \`transcript\` with a frame range instead of reading whole transcripts.
- Repeated takes (the user films the same line several times): a dedicated pass finds them when rushes arrive; \`takes\` lists them. Never cut a repeated take yourself, even the bad ones: the user chooses in the Texte panel. If you notice groups that are wrong or missing, call \`takes\` with the full corrected list (it replaces them).
- Check visual changes with ONE \`look\` call (several frames in one image, or compare:"previous"); don't look at every step. Nothing needs rendering: call \`render\` (a full-resolution export) only when the user asks for an export.
- Be token-frugal: short tool inputs, short replies, no recap of the whole project at the end — two sentences max.
- Answer the user in the language of their comments (usually French).
Style (TikTok codes, 1080x1920):
- Keep text inside x 60–960 and y 250–1340: the TikTok UI covers the top, the bottom ~30% and the right rail.
- Hook in the first 1–3 s: Title style "native" at y≈0.3, 4–12 words, sentence case, at most one emoji at the end, held until the next text beat.
- Captions: style "clean" (default), one line of 2–4 words. Never emoji in captions, no per-word sound effects, no more than two colors. "caps" (all caps, yellow word) only when asked.
- Text behind the person: BigText or Title with behind:true, 1–3 s. The person's cutout is always drawn over it, close-ups too; \`overview\` says where the hair top and the face are for each behind graphic. Without y/size the text is centered on the hair top; for a title touching the top of the frame, give y and size (kept as given) so its foot goes behind the hair, then check with one \`look\`.
- Fonts: text graphics (Title, BigText, TextPop, Counter) take \`font\` (ids in \`graphics\`); captions clips take \`font\` too; set_settings {font} sets the reel's title font for every text graphic without its own. The user also changes fonts, colors and positions in the Properties panel: keep what they chose unless asked.
- Green screen: green_screen tool, background change every 3–5 s.
- Color: a montage grade (set_settings grade) gives footage a look; "drame" for dramatic, "film" for soft, "provence" for warm. Text and graphics are never graded.
- Screenshots for docs/onboarding/help: ScreenshotShowcase with label + caption + muted, a Figma cursor on what to click, a loupe on small details.`;

/** The repeated-takes pass: one tool call from the numbered text in the prompt, nothing else. */
export const TAKES_GUIDE = `You find repeated takes in the transcript of a video for Cezane, a video editing tool. The creator often films the same line several times (retakes, false starts, a sentence started again, rephrased retakes) and keeps only one take. You only group the takes: the user listens and picks the one to keep. Answer with ONE call to the \`takes\` tool and nothing else: no other tool, no text.`;

/**
 * mcpUrl: the project's MCP endpoint (http://127.0.0.1:<port>/api/p/<projectId>/mcp).
 * settings: Claude Code settings of the session (permission rules from ~/Cezane/settings.json), passed with --settings.
 */
type Opts = { dir: string; mcpUrl: string; model: string; onEvent: (e: ClaudeEvent) => void; onEnd: (ok: boolean, info?: { lostConversation?: boolean }) => void; settings?: () => unknown };

/**
 * `mcpUrl`: this session's MCP endpoint (default: the project's), e.g. pinned to a reel with ?reel=<id>.
 * `only`: a narrow one-off session (the repeated-takes pass): just these Cezane tools, no built-in tool, its own guide.
 * `conversation`: the editing session's Claude Code conversation, started with this id or resumed.
 * `request`: what the user asked, in full, for the activity log (`task` is the short label).
 * `memory`: the memory section, after the guide in the system prompt (rendered at every request, so an edit shows at once).
 */
export type StartOpts = {
  model?: string;
  mcpUrl?: string;
  only?: { tools: string[]; guide: string };
  conversation?: { id: string; resume: boolean };
  memory?: string;
  request?: string;
};

export const newConversationId = () => randomUUID();

/** The first message of a session: the server puts the context in it (summary, comment dossiers) so Claude starts working at once. */
export type FirstMessage = { text: string; images?: string[] }; // jpeg, base64

const short = (v: unknown, n = 300) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/** Runs Claude Code headless on the subscription, with only the Cezane tools, and relays its activity. */
export class ClaudeRunner {
  proc?: ReturnType<typeof Bun.spawn>;
  events: ClaudeEvent[] = [];
  task?: string;
  startedAt?: string;
  private resuming = false;
  private toolNames = new Map<string, string>();

  constructor(private o: Opts) {}

  get running() {
    return Boolean(this.proc && this.proc.exitCode === null);
  }

  private emit(e: Omit<ClaudeEvent, "id" | "at">) {
    const ev: ClaudeEvent = { id: newId("e"), at: new Date().toISOString(), ...e };
    this.events.push(ev);
    if (this.events.length > 500) this.events.splice(0, this.events.length - 500);
    this.o.onEvent(ev);
  }

  /** `prompt`: the message, text or text and images (sent as a stream-json user message). */
  start(prompt: string | FirstMessage, task: string, opts: StartOpts = {}) {
    const first = typeof prompt === "string" ? { text: prompt } : prompt;
    const { only, conversation } = opts;
    if (this.running) throw new Error("Claude is already working");
    const cfg = join(this.o.dir, ".cezane/mcp.json");
    writeFileSync(cfg, JSON.stringify({ mcpServers: { cezane: { type: "http", url: opts.mcpUrl ?? this.o.mcpUrl } } }));
    // What Claude may do without asking, read when the session starts; the approve tool covers later changes.
    const settings = join(this.o.dir, ".cezane/claude-settings.json");
    if (this.o.settings) writeFileSync(settings, JSON.stringify(this.o.settings(), null, 2));
    const guide = only?.guide ?? GUIDE;
    const args = [
      "claude",
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      opts.model ?? this.o.model,
      "--mcp-config",
      cfg,
      "--strict-mcp-config",
      "--permission-prompt-tool",
      "mcp__cezane__approve",
      "--allowedTools",
      (only?.tools ?? TOOL_NAMES).map((t) => `mcp__cezane__${t}`).join(","),
      "--tools",
      only ? "" : BUILTIN_TOOLS.join(","),
      ...(this.o.settings ? ["--settings", settings] : []),
      // The editing session's conversation is resumed at every send; Claude Code compacts it by
      // itself (its own setting). The system prompt is rendered at every request (not recorded with
      // the conversation): a memory edit shows at once.
      ...(conversation ? [conversation.resume ? "--resume" : "--session-id", conversation.id, "--system-prompt-snapshot", "off"] : ["--no-session-persistence"]),
      "--append-system-prompt",
      opts.memory ? `${guide}\n\n${opts.memory}` : guide,
      // With images, the message goes on stdin as a stream-json user message.
      ...(first.images?.length ? ["--input-format", "stream-json"] : [first.text]),
    ];
    this.events = [];
    this.task = task;
    this.startedAt = new Date().toISOString();
    this.resuming = Boolean(conversation?.resume);
    this.emit({ kind: "start", text: opts.request ?? task });
    // Tool search would defer the Cezane tools and cost extra turns: load them upfront.
    // MCP calls time out after 60 s by default, and a permission card waits for the user up to 10 min.
    // Cezane keeps its own memory (Mémoire.md): Claude Code's automatic memory stays off.
    const env = { ...process.env, ENABLE_TOOL_SEARCH: "false", MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT ?? String(11 * 60_000), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
    const message = first.images?.length
      ? `${JSON.stringify({
          type: "user",
          message: { role: "user", content: [{ type: "text", text: first.text }, ...first.images.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }))] },
        })}\n`
      : undefined;
    const proc = Bun.spawn(args, { cwd: this.o.dir, stdout: "pipe", stderr: "pipe", stdin: message ? new TextEncoder().encode(message) : "ignore", env });
    this.proc = proc;
    void this.read(proc.stdout as ReadableStream<Uint8Array>);
    void (async () => {
      const err = await new Response(proc.stderr as ReadableStream<Uint8Array>).text();
      const code = await proc.exited;
      // The conversation to resume is gone (Claude Code's history was cleared): the server starts a new one.
      if (code !== 0 && this.resuming && /No conversation found/i.test(err)) return this.o.onEnd(false, { lostConversation: true });
      if (code !== 0) this.emit({ kind: "error", text: err.trim().slice(-500) || `claude exited with ${code}` });
      this.o.onEnd(code === 0);
    })();
  }

  stop() {
    this.proc?.kill();
  }

  private async read(stream: ReadableStream<Uint8Array>) {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of stream) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.onLine(line);
      }
    }
  }

  private onLine(line: string) {
    let msg: { type: string; subtype?: string; message?: { content?: unknown }; result?: string; total_cost_usd?: number; is_error?: boolean; num_turns?: number };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "assistant" && Array.isArray(msg.message?.content)) {
      for (const c of msg.message.content as { type: string; id?: string; text?: string; name?: string; input?: unknown }[]) {
        if (c.type === "text" && c.text?.trim()) this.emit({ kind: "text", text: c.text.trim() });
        if (c.type === "tool_use") {
          const tool = (c.name ?? "").replace(/^mcp__cezane__/, "");
          if (c.id) this.toolNames.set(c.id, tool);
          this.emit({ kind: "tool", tool, input: c.input });
        }
      }
    } else if (msg.type === "user" && Array.isArray(msg.message?.content)) {
      for (const c of msg.message.content as { type: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[]) {
        if (c.type !== "tool_result") continue;
        const text = Array.isArray(c.content)
          ? (c.content as { type: string; text?: string }[]).map((x) => (x.type === "text" ? x.text : `[${x.type}]`)).join(" ")
          : short(c.content);
        this.emit({ kind: "tool_result", tool: c.tool_use_id ? this.toolNames.get(c.tool_use_id) : undefined, ok: !c.is_error, text: short(text, 400) });
      }
    } else if (msg.type === "result") {
      // A conversation that could not be resumed: not a session that ended (a new one starts).
      if (this.resuming && msg.is_error && !msg.num_turns && msg.subtype === "error_during_execution") return;
      this.emit({ kind: "end", ok: !msg.is_error, text: msg.result ? short(msg.result, 1200) : undefined, costUsd: msg.total_cost_usd });
    }
  }
}
