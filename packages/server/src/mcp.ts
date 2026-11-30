import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { type Asset, assetLine, CAPTION_STYLES, captionFixOps, findWordFixes, mergeWordFixes, type WordFixMatch, type LookItem, type Op, clipEnd, findClip, groupsFromPhrases, newId, OpError, previewFile, resolveAnchor, takeGroups, takesText, textDoc } from "@cezane/core";
import { cacheDir, captionsOps, cutSilencesOps, ffmpeg, greenScreenOps, look, timelineWords, transcriptLines } from "@cezane/engine";
import type { Cezane } from "./app";
import { editMemory, type MemoryScope, memoryPath, readMemory } from "./memory";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });

async function imageContent(path: string): Promise<Content> {
  return { type: "image", data: Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64"), mimeType: "image/jpeg" };
}

const EDIT_DOC = `Apply a batch of edit ops to the montage (one revision). Frames at montage fps; srcIn in seconds. Ops:
add_clip {track, clip}: clip = {type:"media", assetId, start, duration, srcIn?, speed?, volume?, muted?, fit?:"cover"|"contain", focus?:{x,y}, zoom?:{from,to,x,y,easing:"linear"|"ease"|"punch"}, cutout?:bool (person cut out), box?:{x,y,w,h} (where it is drawn, 0..1; picture-in-picture, or green screen with cutout), outline?:{width,color} (sticker edge of a cutout), grade?:{lut,intensity,vignette} (overrides the montage look; {lut:"none"} keeps the clip raw), opacity?, transitionIn?:{type:"fade"|"whip"|"zoom"|"slide",frames}} | {type:"graphic", component, props, start, duration, behind?:bool} (see graphics tool)
update_clip {id, set} (graphic props are merged; null removes a field/prop, e.g. {props:{zoom:null}}) · move_clip {id, start?, track?} · trim_clip {id, start?, end?} · split_clip {id, at}
remove_clip {id, ripple?} · cut_range {start, end} (every track, closes the gap; music plays on, ends sooner) · insert_gap {at, frames}
add_track {kind:"video"|"overlay"|"audio", role?:"broll"|"graphics"|"captions"|"music"|"voice"|"sfx", name?, index?} · update_track {track, set:{name,muted,hidden}} · remove_track {track}
set_settings {set:{width,height,fps,background,font,grade:{lut,intensity?,vignette?}}} (font = the reel's title font, ids in \`graphics\`) (grade = color look of all imported footage; LUTs: drame, film, provence, nuit, pastel, noir, or a .cube in the project luts/ folder; captures and generated images are not graded) · set_audio {set:{targetLufs, voice:"none"|"clean"|"podcast", duck, duckDb}}
Tracks stack bottom→top; refer to them by id or name. Text behind the person: give the graphic behind:true (BigText or Title); the person's cutout is drawn over it whatever the framing; without y/size it is placed from the head (overview gives the hair top and face of each behind graphic), a y or size given is kept. Green screen: use the green_screen tool.`;

/**
 * One MCP server per request (stateless Streamable HTTP). It acts on the reel given as ?reel=<id>
 * (Claude sessions are pinned to the reel they started on), else on the project's selected reel.
 */
export function mcpHandler(app: Cezane) {
  return async (req: Request): Promise<Response> => {
    const q = new URL(req.url).searchParams;
    const server = buildServer(app, q.get("reel") ?? undefined, q.get("only")?.split(","));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(req);
  };
}

/** `only`: expose just these tools (a narrow session, fewer tool definitions in Claude's context). */
function buildServer(app: Cezane, reelParam?: string, only?: string[]): McpServer {
  const s = app.store;
  const reelId = reelParam && s.project.montages.some((m) => m.id === reelParam) ? reelParam : s.activeId;
  const reel = () => s.reel(reelId);
  const server = new McpServer({ name: "cezane", version: "0.1.0" });
  if (only) {
    const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
    (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name, ...rest) => (only.includes(name as string) ? register(name, ...rest) : undefined);
  }
  const tmp = (name: string) => {
    const d = s.path(".cezane/tmp");
    mkdirSync(d, { recursive: true });
    return join(d, name);
  };
  const env = () => ({ worker: app.worker, projectDir: s.dir, assets: s.assetMap(), baseUrl: app.baseUrl });

  // Tools that only read are marked so: Claude Code runs them in parallel (a `look` no longer waits behind a generation).
  const readOnly = { readOnlyHint: true } as const;
  /** The assets of the main track (what the transcript and the silences come from). */
  const mainAssets = () => [...new Set((reel().montage.tracks.find((t) => t.role === "main") ?? reel().montage.tracks.find((t) => t.kind === "video"))?.clips.flatMap((c) => (c.type === "media" ? [c.assetId] : [])) ?? [])];
  /** Waits for a derived file of these assets while they are being imported (the transcript comes before the image). */
  const waitFor = async (ids: string[], need: (a: Asset) => boolean) => {
    for (const id of ids) await app.waitDerived(id, need);
  };

  const takes = () => {
    const m = reel().montage;
    const doc = textDoc(m, s.transcript, s.analysis);
    return { doc, groups: takeGroups(doc, m.takes) };
  };

  server.registerTool("overview", { description: "Compact summary: tracks, clips (ids, frames), assets, last export, repeated takes, what the user changed since your last message.", annotations: readOnly }, async () => {
    const changes = app.userChanges(reelId);
    return text(app.projectSummary(reelId) + (changes.length ? `\n\nChanged by the user since your last message:\n${changes.join("\n")}` : ""));
  });

  server.registerTool(
    "clips",
    {
      description: "Clips in full by id: every field, graphic props uncut, and their track. Read a clip before changing what the summary does not show.",
      inputSchema: { ids: z.array(z.string()).min(1).max(30) },
      annotations: readOnly,
    },
    async ({ ids }) => {
      const m = reel().montage;
      const out = ids.map((id) => {
        const t = m.tracks.find((x) => x.clips.some((c) => c.id === id));
        const c = t?.clips.find((x) => x.id === id);
        return c ? `${t!.id} "${t!.name}": ${JSON.stringify(c)}` : `${id}: no such clip`;
      });
      return text(out.join("\n"));
    },
  );

  server.registerTool(
    "assets",
    {
      description: "Every asset of the project (rushes, captures, generated files), with whether the montage uses it. kind and query (in the name) narrow the list.",
      inputSchema: { kind: z.enum(["video", "image", "audio"]).optional(), query: z.string().optional() },
      annotations: readOnly,
    },
    async ({ kind, query }) => {
      const json = JSON.stringify(reel().montage.tracks);
      const q = query?.toLowerCase();
      const list = s.project.assets.filter((a) => (!kind || a.kind === kind) && (!q || a.name.toLowerCase().includes(q) || a.file.toLowerCase().includes(q)));
      if (!list.length) return text("(no asset)");
      return text(list.map((a) => `${assetLine(a)} ${a.file}${json.includes(`"${a.id}"`) ? " · in the montage" : ""}`).join("\n"));
    },
  );

  server.registerTool(
    "takes",
    {
      description:
        "Repeated takes: the same line filmed several times. Without input: the groups, takes as phrase ranges of the numbered text (P1, P2…). With `groups`: sets ALL the groups (replaces the previous ones); [] means none. The user picks the take to keep in the Texte panel: never cut a take yourself.",
      inputSchema: {
        groups: z
          .array(
            z.object({
              takes: z.array(z.string()).min(2).describe('the takes in order, each a phrase or a range: "3", "4-6"'),
              note: z.string().optional().describe("in French, only when it helps choosing (\"la 1 s'arrête au milieu\")"),
            }),
          )
          .optional(),
      },
    },
    async ({ groups }) => {
      if (groups) {
        const { doc } = takes();
        let found;
        try {
          found = groupsFromPhrases(doc, groups);
        } catch (e) {
          return fail(String((e as Error).message));
        }
        reel().edit([{ op: "set_takes", groups: found, searched: app.takesSearched(reelId) }], "claude", `prises en double : ${found.length} groupe(s)`);
        app.changed();
      }
      const t = takes();
      return text(groups ? `saved ${t.groups.length} group(s)` : takesText(t.doc, t.groups));
    },
  );

  server.registerTool(
    "fix_words",
    {
      description:
        "Fix words the transcription misheard (\"aile\" → \"reel\") at the source: the rush's transcript is corrected in the project, so the Texte tab, `transcript` and captions made again keep it; the montage's captions are updated now. Never rewrite caption words for that. find/replace: a word, or the same number of words in a row; frames: only what is said in that range of the montage.",
      inputSchema: {
        fixes: z.array(z.object({ find: z.string(), replace: z.string(), frames: z.tuple([z.number().int(), z.number().int()]).optional() })).min(1),
      },
    },
    async ({ fixes }) => {
      const m = reel().montage;
      const doc = textDoc(m, s.transcript, s.analysis);
      const matches: WordFixMatch[] = [];
      try {
        for (const f of fixes) matches.push(...findWordFixes(doc, f.find, f.replace, f.frames));
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
      if (!matches.length) return fail("not found in the reel's text");
      for (const id of new Set(matches.map((x) => x.assetId))) {
        const a = s.asset(id);
        if (a) a.wordFixes = mergeWordFixes(a.wordFixes, matches.filter((x) => x.assetId === id).map((x) => x.fix));
      }
      s.saveProject();
      const ops = captionFixOps(m, matches);
      const r = ops.length ? reel().edit(ops, "claude", `corrections : ${fixes.map((f) => `${f.find} → ${f.replace}`).join(", ")}`) : undefined;
      app.changed();
      const where = matches.map((x) => (x.frame !== undefined ? `f${x.frame}` : "cut text")).join(", ");
      return text(`${matches.length} word(s) fixed in the transcript (${where})${r ? `; captions updated (rev ${r.revision})` : ""}`);
    },
  );

  server.registerTool(
    "transcript",
    {
      description: "Timestamped transcript. With assetId: the source (seconds). Without: the montage main track in timeline frames, optionally limited to [from,to).",
      inputSchema: { assetId: z.string().optional(), from: z.number().int().optional(), to: z.number().int().optional() },
      annotations: readOnly,
    },
    async ({ assetId, from, to }) => {
      await waitFor(assetId ? [assetId] : mainAssets(), (a) => Boolean(a.derived.transcript));
      if (assetId) {
        const t = s.transcript(assetId);
        return t ? text(`lang=${t.language}\n${transcriptLines(t.words, "s")}`) : fail("no transcript for this asset");
      }
      const words = timelineWords(reel().montage, s.transcript).filter((w) => (from === undefined || w.end > from) && (to === undefined || w.start < to));
      return text(transcriptLines(words, "f", reel().montage.settings.fps) || "(no speech in range)");
    },
  );

  server.registerTool(
    "look",
    {
      description:
        "Render frames of the current montage into ONE labeled image (cheap: always batch frames here). region zooms on a normalized area. compare:'previous' shows each frame before/after the last revision.",
      inputSchema: {
        frames: z.array(z.number().int()).min(1).max(9),
        region: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
        compare: z.string().optional().describe("'previous', or a revision number"),
      },
      annotations: readOnly,
    },
    async ({ frames, region, compare }) => {
      const m = reel().montage;
      let other = undefined;
      if (compare) other = compare === "previous" ? reel().montageAt(reel().revision - 1) : Number.isFinite(Number(compare)) ? reel().montageAt(Number(compare)) : undefined;
      // The image of a video still being imported: wait for its proxy (the rest of the import goes on).
      const shown = [...new Set([m, other].flatMap((x) => x?.tracks.flatMap((t) => t.clips.flatMap((c) => (c.type === "media" ? [c.assetId] : []))) ?? []))];
      await waitFor(shown, (a) => a.kind !== "video" || Boolean(previewFile(a)));
      const items: LookItem[] = frames.flatMap((f) =>
        other
          ? [
              { label: `avant f${f}`, frame: f, montage: other, region },
              { label: `après f${f}`, frame: f, region },
            ]
          : [{ label: `f${f}`, frame: f, region }],
      );
      const out = tmp(`look-${newId("l")}.jpg`);
      // Only the frames shown are cut out (when the montage's passages are not ready): no waiting for a whole rush.
      await app.ensureCutoutsAt(m, frames);
      if (other) await app.ensureCutoutsAt(other, frames);
      await look(m, env(), items, out, other ? 2 : undefined);
      const small = out.replace(/\.jpg$/, ".s.jpg");
      await ffmpeg(["-i", out, "-vf", "scale='min(720,iw)':-2", "-q:v", "5", small]);
      return { content: [await imageContent(small), { type: "text" as const, text: items.map((i) => i.label).join(", ") }] };
    },
  );

  server.registerTool(
    "comment_context",
    { description: "Everything needed to handle review comments in one call: text, where they point now, clips, transcript around, the user's snapshots (one image) and what the user attached.", inputSchema: { ids: z.array(z.string()).min(1) }, annotations: readOnly },
    async ({ ids }) => {
      const d = await commentDossier(app, reelId, ids);
      const content: Content[] = [{ type: "text", text: d.text }];
      for (const i of d.images) content.push({ type: "image", data: i.data, mimeType: "image/jpeg" }, { type: "text", text: i.note });
      return { content };
    },
  );

  server.registerTool(
    "edit",
    { description: EDIT_DOC, inputSchema: { ops: z.array(z.record(z.string(), z.unknown())).min(1), reason: z.string().optional().describe("one line, shown in the version summary") } },
    async ({ ops, reason }) => {
      try {
        const r = reel().edit(ops as Op[], "claude", reason);
        app.changed();
        return text(`rev ${r.revision}: ${r.summary.join("; ")}`);
      } catch (e) {
        return fail(e instanceof OpError || e instanceof Error ? `rejected, nothing changed: ${e.message}` : String(e));
      }
    },
  );

  server.registerTool(
    "cut_silences",
    {
      description: "Deterministically remove silences (and optionally filler words like 'euh', 'um') from the main track, keeping a small padding.",
      inputSchema: { minSilence: z.number().optional().describe("seconds, default 0.4"), padding: z.number().optional().describe("seconds kept around speech, default 0.1"), fillers: z.boolean().optional(), clipIds: z.array(z.string()).optional() },
    },
    async (o) => {
      await waitFor(mainAssets(), (a) => Boolean(a.derived.analysis && (!a.hasAudio || a.derived.transcript)));
      const { ops, removedFrames } = cutSilencesOps(reel().montage, s.analysis, s.transcript, o);
      if (!ops.length) return text("nothing to cut");
      const r = reel().edit(ops, "claude", `silences coupés (${(removedFrames / reel().montage.settings.fps).toFixed(1)} s)`);
      app.changed();
      return text(`rev ${r.revision}: ${ops.length} cuts, ${(removedFrames / reel().montage.settings.fps).toFixed(1)}s removed`);
    },
  );

  server.registerTool(
    "captions",
    {
      description:
        "Create word-by-word captions from the transcript of the main track (replaces existing captions). Re-run after cutting. Styles: clean (default: serif, whole page shown, words go from 40% to white as they are said, no color change), native (TikTok Sans with stroke), pill (active word on a pill), box (page on a box, color = box color), caps (all-caps yellow word, dated: only when asked). Pages are one line of 2–4 words; bottom = y 0.65, set y≈0.45 when the lower half holds a screen or a cut-out person. What is not given (style, position, y, color, font) stays as the captions had it.",
      inputSchema: {
        style: z.enum(CAPTION_STYLES).optional(),
        position: z.enum(["top", "center", "bottom"]).optional(),
        y: z.number().min(0.1).max(0.9).optional(),
        color: z.string().optional(),
        font: z.string().optional().describe("font id (see `graphics`) instead of the style's"),
        wordsPerPage: z.number().int().min(1).max(8).optional(),
      },
    },
    async (o) => {
      await waitFor(mainAssets(), (a) => Boolean(a.derived.transcript));
      const { ops, words } = captionsOps(reel().montage, s.transcript, o);
      if (!words) return fail("no transcribed speech on the main track");
      const r = reel().edit(ops, "claude", `sous-titres${o.style ? ` ${o.style}` : ""}`);
      app.changed();
      return text(`rev ${r.revision}: captions with ${words} words`);
    },
  );

  server.registerTool(
    "green_screen",
    {
      description:
        "Green screen (TikTok explainer + screen): over [start,end) frames, the background assets (images, screenshots, videos) take turns behind the speaker of the main track, cut out and anchored at the bottom (scale = share of the frame, ~0.6). Captions move above the speaker automatically. Change backgrounds every 3–5 s.",
      inputSchema: {
        start: z.number().int().min(0),
        end: z.number().int().min(1),
        backgrounds: z.array(z.string()).min(1),
        scale: z.number().min(0.35).max(1).optional(),
        align: z.enum(["center", "left", "right"]).optional(),
        outline: z.boolean().optional().describe("white sticker edge around the speaker"),
      },
    },
    async (o) => {
      const missing = o.backgrounds.filter((id) => !s.asset(id));
      if (missing.length) return fail(`unknown assets: ${missing.join(", ")}`);
      const r = reel().edit(greenScreenOps(reel().montage, o), "claude", "green screen");
      app.changed();
      return text(`rev ${r.revision}: ${r.summary.join("; ")}`);
    },
  );

  server.registerTool(
    "audio_cleanup",
    {
      description:
        "Voice processing preset, music level and loudness target for the mix (deterministic, ffmpeg). duck: \"bed\" (default) keeps the music constant, bedDb (default 15) dB under the voice; \"sidechain\" ducks it by up to duckDb while the voice speaks (pumps); false leaves it at its clip volumes. Clips on an sfx track skip the voice chain and the ducking.",
      inputSchema: {
        voice: z.enum(["none", "clean", "podcast"]).optional(),
        targetLufs: z.number().optional(),
        duck: z.union([z.enum(["bed", "sidechain"]), z.literal(false)]).optional(),
        bedDb: z.number().optional(),
        duckDb: z.number().optional(),
      },
    },
    async (set) => {
      const r = reel().edit([{ op: "set_audio", set }], "claude", "réglages audio");
      app.changed();
      return text(`rev ${r.revision}: audio ${JSON.stringify(set)}`);
    },
  );

  server.registerTool("graphics", { description: "Catalog of motion-design components usable in graphic clips, with their props.", annotations: readOnly }, async () => {
    const { graphicInfos } = (await import("@cezane/remotion/src/catalog.ts")) as { graphicInfos: () => { name: string; description: string; props: Record<string, string>; defaultDuration: number }[] };
    const { typefacesDoc } = (await import("@cezane/remotion/src/typefaces.ts")) as { typefacesDoc: () => string };
    const list = graphicInfos().map((g) => `${g.name} (${g.defaultDuration}f): ${g.description}\n  props: ${Object.entries(g.props).map(([k, v]) => `${k}: ${v}`).join("; ")}`);
    return text(`${list.join("\n")}\nFonts (\`font\` of text graphics and captions clips; set_settings font = the reel's title font): ${typefacesDoc()}`);
  });

  server.registerTool(
    "import",
    {
      description:
        "Bring media into the project as assets; ingestion runs in the background (normalize, transcript, analysis). paths: local files. url: download the video of a link (YouTube, TikTok, Instagram, X…) into Collés/ with yt-dlp, only from/to (seconds) when given. For a screenshot of a page or a post, use `capture`.",
      inputSchema: {
        paths: z.array(z.string()).min(1).optional(),
        url: z.string().optional(),
        from: z.number().min(0).optional(),
        to: z.number().min(0).optional(),
        name: z.string().optional().describe("url: readable file name in Collés/ (default: the video title)"),
        wait: z.boolean().optional(),
      },
    },
    async ({ paths, url, from, to, name, wait }) => {
      if (url) {
        const job = await app.download({ url, from, to, name }).catch((e: Error) => ({ status: "error" as const, error: e.message, result: undefined }));
        if (job.status === "error" || !job.result?.assetId) return fail(job.error ?? "download failed");
        if (wait) await app.waitIngest(job.result.assetId);
        const a = s.asset(job.result.assetId)!;
        return text(`${a.id} "${a.name}" ${a.kind} ${a.duration?.toFixed(1) ?? "?"}s ${a.width}x${a.height} ${a.status} → ${a.file}`);
      }
      if (!paths?.length) return fail("paths or url required");
      const assets = await app.importFiles(paths, undefined, { wait });
      return text(assets.map((a) => `${a.id} "${a.name}" ${a.kind} ${a.status}`).join("\n"));
    },
  );

  server.registerTool(
    "capture",
    {
      description:
        "Capture an app as a new asset (saved in the project's Captures/ folder): a web page in Chrome (screenshot or scrolling recording) or the booted iOS simulator (screenshot or recording). Chrome uses Cezane's profile, where the user signs in to sites (X, Instagram, LinkedIn): a login wall means the user must sign in there. One capture at a time across projects: it may wait.",
      inputSchema: {
        target: z.enum(["web", "ios"]),
        mode: z.enum(["screenshot", "video"]).default("screenshot"),
        url: z.string().optional(),
        width: z.number().int().optional(),
        height: z.number().int().optional(),
        fullPage: z.boolean().optional(),
        element: z.string().optional().describe("web screenshot of this element only (CSS selector), e.g. a post: 'article'"),
        seconds: z.number().optional(),
        actions: z.array(z.record(z.string(), z.unknown())).optional().describe("web: [{wait:ms}|{click:sel}|{type:[sel,text]}|{scroll:px,ms?}|{goto:url}|{hover:sel}]"),
        name: z.string().optional().describe("readable file name in Captures/, e.g. 'onboarding-step-1' (default: from the URL)"),
      },
    },
    async (o) => {
      // Queued behind any other capture (all projects share one simulator and one Chrome).
      const job = await app.capture({ ...o, actions: o.actions as never }).catch((e: Error) => ({ status: "error" as const, error: e.message, result: undefined }));
      if (job.status === "error" || !job.result?.assetId) return fail(job.error ?? "capture failed");
      await app.waitIngest(job.result.assetId);
      const a = s.asset(job.result.assetId)!;
      return text(`${a.id} "${a.name}" ${a.kind} ${a.width}x${a.height} → ${a.file}`);
    },
  );

  server.registerTool(
    "generate",
    {
      description: "Generate an asset with an AI provider (codex/imagegen: free image; claude/haiku|sonnet: text; fal/*: paid, asks the user). Waits for the result.",
      inputSchema: { provider: z.string(), model: z.string(), kind: z.enum(["image", "video", "text", "audio"]), prompt: z.string(), inputs: z.array(z.string()).optional().describe("asset ids used as references") },
    },
    async (req) => {
      const job = await app.generate(req, { askPermission: true }).catch((e: Error) => ({ status: "error", error: e.message, result: undefined }) as const);
      if (job.status === "error") return fail(job.error ?? "failed");
      return text(job.result?.assetId ? `asset ${job.result.assetId}` : String(job.result?.text ?? ""));
    },
  );

  server.registerTool(
    "canvas",
    {
      description: "Read the creative canvas (compact list of shapes) or add a note/text/image to it. The user owns the canvas: only add what was asked.",
      inputSchema: { action: z.enum(["read", "add_note", "add_text", "add_image"]), canvasId: z.string().optional(), text: z.string().optional(), assetId: z.string().optional(), x: z.number().optional(), y: z.number().optional() },
    },
    async (o) => {
      const id = o.canvasId ?? s.project.canvases[0]?.id;
      const doc = id ? s.canvas(id) : undefined;
      if (!doc) return fail("no canvas");
      const store = ((doc.snapshot as { document?: { store?: Record<string, Record<string, unknown>> } } | undefined)?.document?.store ?? {}) as Record<string, Record<string, unknown>>;
      if (o.action === "read") {
        const shapes = [...Object.values(store).filter((r) => r.typeName === "shape"), ...doc.pending];
        const lines = shapes.map((r) => {
          const p = (r.props ?? {}) as Record<string, unknown>;
          const meta = (r.meta ?? {}) as Record<string, unknown>;
          const rich = JSON.stringify(p.richText ?? "").match(/"text":"([^"]*)"/g)?.map((x) => x.slice(8, -1)).join(" ") ?? "";
          const t = typeof p.text === "string" ? p.text : typeof p.prompt === "string" ? p.prompt : rich;
          return `${r.id} ${r.type} @${Math.round(Number(r.x))},${Math.round(Number(r.y))}${meta.assetId ? ` asset=${meta.assetId}` : ""}${p.assetId ? ` asset=${p.assetId}` : ""} ${t.slice(0, 80)}`;
        });
        return text(lines.join("\n") || "(empty canvas)");
      }
      // Partial tldraw shapes: the UI creates them with the editor (which fills every default prop).
      const shapeId = `shape:${newId("cl")}`;
      const base = { id: shapeId, typeName: "shape", x: o.x ?? 0, y: o.y ?? 0, meta: { by: "claude" } };
      const rich = (t: string) => ({ type: "doc", content: t.split("\n").map((l) => ({ type: "paragraph", content: l ? [{ type: "text", text: l }] : [] })) });
      let record: Record<string, unknown>;
      if (o.action === "add_note") record = { ...base, type: "note", props: { color: "yellow", font: "sans", size: "s", richText: rich(o.text ?? "") } };
      else if (o.action === "add_text") record = { ...base, type: "text", props: { richText: rich(o.text ?? ""), font: "sans", size: "s", autoSize: false, w: 420 } };
      else {
        const a = o.assetId ? s.asset(o.assetId) : undefined;
        if (!a) return fail("assetId required");
        const gen = a.provenance.type === "generated" ? a.provenance : undefined;
        const kind = a.kind === "audio" ? "audio" : a.kind;
        const h = a.width && a.height ? Math.round((300 * a.height) / a.width) + 96 : 380;
        record = {
          ...base,
          type: "gen-card",
          props: { w: 300, h, kind, prompt: o.text ?? gen?.prompt ?? a.name, provider: gen?.provider ?? "", model: gen?.model ?? "", status: "done", assetId: a.id, versions: [a.id], chosen: 0 },
          meta: { by: "claude", assetId: a.id },
        };
      }
      s.saveCanvas({ ...doc, pending: [...doc.pending, record] });
      app.broadcast({ type: "canvas", canvasId: doc.id, put: [record], remove: [] });
      return text(`added ${shapeId}`);
    },
  );

  server.registerTool(
    "render",
    { description: "Export the montage to Exports/ in full resolution (slow). Only when the user asks for an export: they watch the montage live, nothing needs rendering.", inputSchema: { summary: z.string().optional() } },
    async () => {
      const e = app.exportReel(reelId);
      return text(`exporting revision ${e.revision} to Exports/`);
    },
  );

  server.registerTool(
    "resolve",
    {
      description: "Close a comment you handled, with a one-line note of what you changed (the user never answers it). done:false sends it back to the user with the reason (refused, impossible).",
      inputSchema: { commentId: z.string(), note: z.string(), done: z.boolean().default(true) },
    },
    async ({ commentId, note, done }) => {
      const c = app.comment(commentId, reelId);
      c.note = note;
      c.status = done ? "done" : "draft";
      c.doneAt = done ? reel().revision : undefined;
      s.saveComments();
      app.changed();
      return text(`#${c.n} ${done ? "done" : "back to the user"}`);
    },
  );

  server.registerTool(
    "memory",
    {
      description:
        "Your lasting memory, in the system prompt of every session; the user reads and edits it on Cezane's home. scope global: all the user's videos; project: this project (audience, people, brand, tone, each reel's direction); both: a lasting rule given in this project, written in both. kind consigne: what the user asked you to remember or stated as a rule (remove or change one only when they ask); retenu (default): what you inferred yourself, and your notes on each reel. add: short bullets; remove: the lines of that kind that contain these texts (outdated, or merged into a new bullet). Without add/remove: the files.",
      inputSchema: {
        scope: z.enum(["project", "global", "both"]),
        kind: z.enum(["consigne", "retenu"]).optional(),
        add: z.array(z.string()).optional(),
        remove: z.array(z.string()).optional(),
      },
    },
    async ({ scope, kind, add, remove }) => {
      const scopes: MemoryScope[] = scope === "both" ? ["project", "global"] : [scope];
      if (!add?.length && !remove?.length) return text(scopes.map((sc) => `[${sc}]\n${readMemory(memoryPath(sc, s.dir)) || "(empty)"}`).join("\n\n"));
      const notes = scopes.map((sc) => {
        const r = editMemory(memoryPath(sc, s.dir), sc, { add, remove, kind }, s.project.name);
        app.memoryChanged(sc);
        return [
          r.removed ? `${r.removed} line(s) removed from ${sc}` : "",
          r.spared ? `${r.spared} consigne(s) in ${sc} also match: the user's, kept (remove them only if they asked, with kind consigne)` : "",
          r.long ? `${sc} retenu is long: merge or remove outdated lines` : "",
        ].filter(Boolean);
      });
      return text([`saved (${scopes.join(" + ")}, ${kind ?? "retenu"})`, ...notes.flat()].join(". "));
    },
  );

  server.registerTool(
    "approve",
    { description: "Permission prompt (internal).", inputSchema: { tool_name: z.string(), input: z.record(z.string(), z.unknown()), tool_use_id: z.string().optional() } },
    async ({ tool_name, input }) => {
      const r = await app.approve(tool_name, input);
      return text(JSON.stringify(r.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: r.message ?? "refused by the user" }));
    },
  );

  void findClip;
  return server;
}

/** Text for Claude, and images (jpeg, base64) with what each one is. */
export type Dossier = { text: string; images: { data: string; note: string }[] };

/**
 * The dossier of some review comments: text, where they point now, clips there, transcript around,
 * the comment snapshots side by side (one image) and what the user attached (one image each). Used
 * by the `comment_context` tool and by the message of a comment send.
 */
export async function commentDossier(app: Cezane, reelId: string, ids: string[]): Promise<Dossier> {
  const s = app.store;
  const reel = () => s.reel(reelId);
  const lines: string[] = [];
  const snaps: { path: string; region?: { x: number; y: number; w: number; h: number }; pin?: { x: number; y: number } }[] = [];
  const attached: { id: string; n: number }[] = [];
  const m = reel().montage;
  const fps = m.settings.fps;
  for (const id of ids) {
    const c = app.comment(id, reelId);
    lines.push(`## ${c.id} #${c.n}`, `user: ${c.text}`);
    if (c.note && c.status !== "done") lines.push(`sent back last time with your note: ${c.note}`);
    const a = c.anchor;
    if (a.kind === "montage") {
      const r = resolveAnchor(a, m);
      lines.push(`made at revision ${a.revision ?? "?"} on f${a.frame}${a.frameEnd ? `-${a.frameEnd}` : ""}; now at f${r.frame}${r.frameEnd ? `-${r.frameEnd}` : ""} (${r.status})`);
      if (a.region) lines.push(`zone x=${a.region.x.toFixed(2)} y=${a.region.y.toFixed(2)} w=${a.region.w.toFixed(2)} h=${a.region.h.toFixed(2)} (normalized)`);
      if (a.pin) lines.push(`pin x=${a.pin.x.toFixed(2)} y=${a.pin.y.toFixed(2)}`);
      const hits = m.tracks.flatMap((t) => t.clips.filter((cl) => r.frame >= cl.start && r.frame < clipEnd(cl)).map((cl) => `${cl.id}@${t.name}`));
      if (hits.length) lines.push(`clips there: ${hits.join(", ")}`);
      const from = r.frame - 3 * fps;
      const to = (r.frameEnd ?? r.frame) + 3 * fps;
      const words = timelineWords(m, s.transcript).filter((w) => w.end > from && w.start < to);
      if (words.length) lines.push(`speech: ${transcriptLines(words, "f", fps)}`);
    } else {
      lines.push(`canvas ${a.canvasId}${a.shapeId ? ` shape ${a.shapeId}` : ""}`);
    }
    const mine = (c.attachments ?? []).filter((x) => s.asset(x));
    if (mine.length) lines.push("attached (assets in Collés/, images below):", ...mine.map((x) => attachmentLine(s.asset(x)!)));
    for (const x of mine) attached.push({ id: x, n: c.n });
    if (c.snapshot && existsSync(s.path(c.snapshot))) snaps.push({ path: s.path(c.snapshot), region: a.region, pin: a.pin });
  }
  const images: Dossier["images"] = [];
  const snapshot = snaps.length ? await snapshotsImage(s.path(".cezane/tmp"), snaps) : undefined;
  if (snapshot) images.push({ data: snapshot, note: `snapshots of the commented frames, in order${snaps.length > 4 ? " (first 4)" : ""}` });
  for (const x of attached) {
    const data = await attachmentImage(app, x.id);
    if (data) images.push({ data, note: `#${x.n} attachment ${x.id}` });
  }
  return { text: withImageList(lines, images), images };
}

/** What the user attached to an instruction typed in the Claude tab: one line each, and their images. */
export async function attachmentsDossier(app: Cezane, ids: string[]): Promise<Dossier> {
  const assets = ids.map((id) => app.store.asset(id)).filter((a): a is Asset => Boolean(a));
  const images: Dossier["images"] = [];
  for (const a of assets) {
    const data = await attachmentImage(app, a.id);
    if (data) images.push({ data, note: `attachment ${a.id}` });
  }
  return { text: withImageList(assets.map(attachmentLine), images), images };
}

/** The images come after the text of the message: say which is which. */
function withImageList(lines: string[], images: Dossier["images"]): string {
  return images.length > 1 ? [...lines, `images in order: ${images.map((i, k) => `${k + 1}) ${i.note}`).join("; ")}`].join("\n") : lines.join("\n");
}

/** `- a_x "colle-01" image 1170x2532 (pasted) Collés/colle-01.png`, and the URL of a downloaded link. */
function attachmentLine(a: Asset): string {
  const p = a.provenance;
  return `${assetLine(a)} ${a.file}${p.type === "pasted" && p.from === "link" ? ` from ${p.target}` : ""}`;
}

/**
 * An attachment as Claude sees it in the message: an image at most 1024 px on its long side (about
 * 800 tokens; Claude can Read the file for details), a video as 4 frames side by side, nothing for audio.
 */
async function attachmentImage(app: Cezane, id: string): Promise<string | undefined> {
  const s = app.store;
  let a = s.asset(id);
  if (!a || a.kind === "audio") return undefined;
  if (a.kind === "image" && a.status === "ingesting") {
    await app.waitIngest(id); // quick for an image; a HEIC is readable once normalized
    a = s.asset(id) ?? a;
  }
  const src = a.kind === "image" && a.derived.normalized ? join(cacheDir(a.hash), a.derived.normalized) : s.path(a.file);
  if (!existsSync(src)) return undefined;
  const dir = s.path(".cezane/tmp");
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `att-${newId("x")}.jpg`);
  try {
    if (a.kind === "image") await ffmpeg(["-i", src, "-vf", "scale=1024:1024:force_original_aspect_ratio=decrease", "-frames:v", "1", "-q:v", "4", out]);
    else {
      const d = a.duration ?? 0;
      const h = a.width && a.height && a.width > a.height ? Math.round((384 * a.height) / a.width / 2) * 2 : 512;
      const times = [0.125, 0.375, 0.625, 0.875].map((f) => (d * f).toFixed(2));
      const inputs = times.flatMap((t) => ["-ss", t, "-i", src]);
      const chains = times.map((_, i) => `[${i}:v]scale=-2:${h},setsar=1[v${i}]`).join(";");
      await ffmpeg([...inputs, "-filter_complex", `${chains};[v0][v1][v2][v3]hstack=inputs=4[o]`, "-map", "[o]", "-frames:v", "1", "-q:v", "4", out]);
    }
    return Buffer.from(await Bun.file(out).arrayBuffer()).toString("base64");
  } catch (e) {
    console.error(`[claude] attachment ${id}: ${e instanceof Error ? e.message : e}`);
    return undefined;
  } finally {
    rmSync(out, { force: true });
  }
}

/** The snapshots side by side, zone outlined in red. An unreadable snapshot costs the image, never the dossier's text. */
async function snapshotsImage(dir: string, snaps: { path: string; region?: { x: number; y: number; w: number; h: number }; pin?: { x: number; y: number } }[]): Promise<string | undefined> {
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `ctx-${newId("x")}.jpg`);
  const inputs = snaps.slice(0, 4).flatMap((x) => ["-i", x.path]);
  const chains = snaps.slice(0, 4).map((x, i) => {
    const box = x.region
      ? `,drawbox=x=iw*${x.region.x}:y=ih*${x.region.y}:w=iw*${x.region.w}:h=ih*${x.region.h}:color=red@0.9:t=6`
      : x.pin
        ? `,drawbox=x=iw*${x.pin.x}-18:y=ih*${x.pin.y}-18:w=36:h=36:color=red@0.9:t=8`
        : "";
    return `[${i}:v]scale=-2:640${box}[s${i}]`;
  });
  const n = Math.min(4, snaps.length);
  const stack = n > 1 ? `;${Array.from({ length: n }, (_, i) => `[s${i}]`).join("")}hstack=inputs=${n}[o]` : "";
  try {
    await ffmpeg([...inputs, "-filter_complex", `${chains.join(";")}${stack}`, "-map", n > 1 ? "[o]" : "[s0]", "-frames:v", "1", "-q:v", "5", out]);
    return Buffer.from(await Bun.file(out).arrayBuffer()).toString("base64");
  } catch (e) {
    console.error(`[claude] dossier image: ${e instanceof Error ? e.message : e}`);
    return undefined;
  } finally {
    rmSync(out, { force: true });
  }
}
