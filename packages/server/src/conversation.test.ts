import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeEvent, Comment, ServerState } from "@cezane/core";
import { StillWorker, tempDir, until } from "../test/helpers";
import type { Cezane } from "./app";
import { CACHE_DIR } from "@cezane/engine";
import { BUILTIN_TOOLS } from "./claude";
import { startHttp } from "./http";
import { Hub } from "./hub";
import { editMemory, memoryPrompt, putMemory, readSections } from "./memory";
import { legacyComment } from "./store";

const t = tempDir("cezane-conversation-");

describe("one conversation with Claude per editing session on a reel", () => {
  const port = 51_000 + Math.floor(Math.random() * 2000);
  const base = `http://127.0.0.1:${port}`;
  let hub: Hub;
  let server: ReturnType<typeof startHttp>;
  let app: Cezane;
  let pid: string;
  const oldPath = process.env.PATH;
  const calls = join(t.dir, "calls");
  const lost = join(t.dir, "lost"); // while it exists, a resumed conversation is not found
  let n = 0;

  const call = async <T>(method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}/api/p/${pid}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: (r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as T };
  };
  /** Runs one send and returns the arguments the (fake) claude got. */
  const send = async (path: string, body: unknown) => {
    const before = n;
    expect((await call("POST", `/claude/${path}`, body)).status).toBe(200);
    await until(() => existsSync(join(calls, String(before + 1))) && !app.claude.running && !app.state().claude.running, 10_000, "claude ends");
    n = before + 1;
    // A lost conversation runs claude twice: the last call is the one that worked.
    while (existsSync(join(calls, String(n + 1)))) n += 1;
    return readFileSync(join(calls, String(n)), "utf8").split("\n");
  };
  const arg = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
  /** Calls a Cezane MCP tool as Claude would, returns its text. */
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await fetch(`${base}/api/p/${pid}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return ((await r.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text;
  };

  beforeAll(() => {
    // A fake `claude`: records its arguments (one file per call), ends well, or does not find the
    // conversation to resume while `lost` exists.
    const bin = join(t.dir, "bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(calls, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh
i=$(ls '${calls}' | wc -l | tr -d ' '); i=$((i+1))
printf '%s\\n' "$@" > '${calls}'/$i
for a in "$@"; do if [ "$a" = "--resume" ] && [ -e '${lost}' ]; then
  echo '{"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0}'; echo 'No conversation found with session ID: x' >&2; exit 1; fi; done
sleep 0.2
echo '{"type":"result","is_error":false,"result":"ok"}'
`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:${oldPath}`;
    hub = new Hub({ port, home: join(t.dir, "Cezane"), demos: false, watch: false, worker: new StillWorker() });
    server = startHttp(hub, port);
    pid = hub.create("Conversation").id;
    app = hub.get(pid);
  });
  afterAll(async () => {
    process.env.PATH = oldPath;
    server.stop(true);
    await hub.stop();
    t.cleanup();
  });

  test("the first send starts the reel's conversation, lean: Cezane's built-in tools only, the memory in the system prompt", async () => {
    editMemory(join(app.store.dir, "Mémoire.md"), "project", { add: ["Le public : des développeurs indés"] }, "Conversation");
    const args = await send("ask", { text: "Monte ce titre", frame: 45 });
    expect(args).toContain("--session-id");
    expect(args).not.toContain("--resume");
    expect(arg(args, "--tools")).toBe(BUILTIN_TOOLS.join(","));
    expect(args).not.toContain("--autocompact"); // Claude Code compacts by itself
    expect(arg(args, "--model")).toBe("sonnet");
    expect(arg(args, "--system-prompt-snapshot")).toBe("off");
    // The guide and the memory: one multi-line argument.
    const system = args.slice(args.indexOf("--append-system-prompt") + 1).join("\n");
    expect(system).toContain("Memory (kept with the `memory` tool");
    expect(system).toContain("## This project\n### Retenu par Claude (yours: keep it short and current)\n- Le public : des développeurs indés");
    const message = args.join("\n");
    expect(message).toContain("Monte ce titre");
    expect(message).toContain("Where the user is: frame 45 (1.5s)");
    expect(message).toContain("Project summary (the same as `overview`)");
    const conv = app.store.conversations[app.store.activeId]!;
    expect(conv).toMatchObject({ sessionId: arg(args, "--session-id"), sends: 1 });
    expect(app.state().claude.conversation).toMatchObject({ sends: 1 });
  });

  test("the next send resumes it: the request only (the project is in the conversation); overview tells what the user changed", async () => {
    const id = app.store.conversations[app.store.activeId]!.sessionId;
    expect((await call("POST", "/edit", { ops: [{ op: "set_settings", set: { fps: 30 } }], reason: "réglages changés à la main" })).status).toBe(200);
    expect(app.userChanges(app.store.activeId).join("\n")).toContain("réglages changés à la main");
    const args = await send("ask", { text: "Et maintenant ?" });
    expect(arg(args, "--resume")).toBe(id);
    const message = args.slice(args.indexOf("--append-system-prompt") + 1).join("\n");
    expect(message).toContain("Et maintenant ?");
    expect(message).not.toContain("Project summary");
    expect(message).not.toContain("réglages changés à la main");
    expect(message).not.toContain("Where the user is");
    expect(app.store.conversations[app.store.activeId]!.sends).toBe(2);
    // Claude's last send is the new reference: nothing changed since.
    expect(app.userChanges(app.store.activeId)).toEqual([]);
  });

  test("the Claude tab shows the whole editing session, with what the user asked in full", async () => {
    const log = (await call<ClaudeEvent[]>("GET", "/claude/log")).data;
    const starts = log.filter((e) => e.kind === "start").map((e) => e.text);
    expect(starts).toEqual(["Monte ce titre", "Et maintenant ?"]);
    expect(log.every((e) => e.montageId === app.store.activeId)).toBe(true);
    const id = app.store.conversations[app.store.activeId]!.sessionId;
    expect(existsSync(join(app.store.dir, ".cezane/conversations", `${id}.jsonl`))).toBe(true);
  });

  test("the model is chosen in the app: the next send uses it", async () => {
    expect((await call("PUT", "/claude/models", { model: "opus", takesModel: "haiku" })).status).toBe(200);
    expect(app.state().claude).toMatchObject({ model: "opus", takesModel: "haiku" });
    const args = await send("ask", { text: "Avec Opus" });
    expect(arg(args, "--model")).toBe("opus");
    expect(args).toContain("--resume"); // same session, another model
    expect((await call("PUT", "/claude/models", { model: "sonnet", takesModel: "" })).status).toBe(200);
    expect(app.state().claude.takesModel).toBe("sonnet");
  });

  test("tools: clips gives graphic props uncut, overview cuts long ones and lists only the montage's assets", async () => {
    const long = "x".repeat(400);
    const ops = [{ op: "add_track", kind: "overlay", role: "graphics", name: "Gfx" }, { op: "add_clip", track: "Gfx", clip: { type: "graphic", component: "Title", start: 0, duration: 30, props: { text: long } } }];
    expect((await call("POST", "/edit", { ops })).status).toBe(200);
    const clip = app.store.montage.tracks.flatMap((t) => t.clips).find((c) => c.type === "graphic")!;
    const overview = await tool("overview", {});
    expect(overview).toContain("… (cut: `clips` gives all)");
    expect(overview).not.toContain(long);
    expect(await tool("clips", { ids: [clip.id] })).toContain(long);
    expect(await tool("assets", {})).toBe("(no asset)");
  });

  test("comments go one way: sent with their dossier, done when the session ends, gone from the app", async () => {
    const anchor = { kind: "montage", montageId: app.store.activeId, frame: 0 };
    const a = (await call<Comment>("POST", "/comments", { anchor, text: "Le titre est trop haut" })).data;
    const b = (await call<Comment>("POST", "/comments", { anchor, text: "Coupe le silence" })).data;
    expect((await call("PATCH", `/comments/${b.id}`, { text: "Coupe le long silence" })).status).toBe(200);
    const args = await send("send", { commentIds: [a.id, b.id] });
    const message = args.join("\n");
    expect(message).toContain("Comment dossiers (the same as `comment_context`)");
    expect(message).toContain("user: Le titre est trop haut");
    expect(message).toContain("user: Coupe le long silence");
    // Claude did not send them back: done, out of the app; the store keeps them for Claude.
    const st = (await call<ServerState>("GET", "/state")).data;
    expect(st.comments).toEqual([]);
    expect(app.store.comments.map((c) => c.status)).toEqual(["done", "done"]);
    expect(st.reels!.find((r) => r.active)!.comments).toEqual({ open: 0 });
    expect((await call("PATCH", `/comments/${a.id}`, { text: "trop tard" })).status).toBe(409);
  });

  test("a new editing session (the button, or an hour without a send) starts from the summary and the memory", async () => {
    const old = app.store.conversations[app.store.activeId]!.sessionId;
    expect((await call("POST", "/claude/new-conversation")).status).toBe(200);
    expect(app.state().claude.conversation).toBeUndefined();
    // The Claude tab starts over with the new session.
    expect((await call<ClaudeEvent[]>("GET", "/claude/log")).data.filter((e) => e.kind === "start")).toEqual([]);
    let args = await send("ask", { text: "On reprend" });
    const fresh = arg(args, "--session-id")!;
    expect(fresh).not.toBe(old);
    let message = args.slice(args.indexOf("--append-system-prompt") + 1).join("\n");
    expect(message).toContain("Project summary (the same as `overview`)");
    expect(message).toContain("## This project\n### Retenu par Claude (yours: keep it short and current)\n- Le public : des développeurs indés");
    expect(message).not.toContain("Le titre est trop haut"); // handled comments: the memory carries what matters

    // An hour later: the session is over, the next send starts another one.
    app.store.conversations[app.store.activeId]!.lastAt = new Date(Date.now() - 61 * 60_000).toISOString();
    expect(app.state().claude.conversation).toBeUndefined();
    args = await send("ask", { text: "Bonjour" });
    expect(args).not.toContain("--resume");
    expect(arg(args, "--session-id")).not.toBe(fresh);
    message = args.join("\n");
    expect(message).toContain("Project summary (the same as `overview`)");
  });

  test("a conversation that cannot be resumed: the same send in a new one", async () => {
    const old = app.store.conversations[app.store.activeId]!.sessionId;
    writeFileSync(lost, "");
    const args = await send("ask", { text: "Encore une chose" });
    rmSync(lost);
    expect(args).toContain("--session-id");
    expect(arg(args, "--session-id")).not.toBe(old);
    expect(args.join("\n")).toContain("Encore une chose");
    expect(app.store.conversations[app.store.activeId]!.sessionId).toBe(arg(args, "--session-id")!);
    expect(app.state().claude.running).toBe(false);
  });

  test("undoing Claude's session puts its comments back to send", async () => {
    const anchor = { kind: "montage", montageId: app.store.activeId, frame: 0 };
    const c = (await call<Comment>("POST", "/comments", { anchor, text: "Plus de musique" })).data;
    const before = app.store.revision;
    // A send that changes the montage (as Claude would), so that there is a session to undo.
    const resolveAfter = (async () => {
      await until(() => app.state().claude.running, 5000, "claude starts");
      app.store.edit([{ op: "set_settings", set: { fps: 30 } }], "claude", "musique");
    })();
    await send("send", { commentIds: [c.id] });
    await resolveAfter;
    expect(app.store.revision).toBeGreaterThan(before);
    expect((await call("POST", "/undo-session")).status).toBe(200);
    const back = app.store.comments.find((x) => x.id === c.id)!;
    expect(back).toMatchObject({ status: "draft" });
    expect(back.doneAt).toBeUndefined();
    expect(app.userChanges(app.store.activeId).join("\n")).toContain("undid your whole session");
  });

  test("a misheard word is fixed in the transcript: captions made again keep it", async () => {
    const hash = `fixhash${Date.now()}`;
    mkdirSync(join(CACHE_DIR, hash), { recursive: true });
    const words = [{ text: "Mon", start: 0, end: 0.3 }, { text: "premier", start: 0.3, end: 0.7 }, { text: "aile,", start: 0.7, end: 1.1 }, { text: "voilà.", start: 1.2, end: 1.6 }];
    writeFileSync(join(CACHE_DIR, hash, "transcript.json"), JSON.stringify({ language: "fr", words }));
    app.store.project.assets.push({ id: "a_fix", kind: "video", name: "rush", hash, file: "Rushes/rush.mov", duration: 2, width: 1080, height: 1920, fps: 30, hasAudio: true, provenance: { type: "import", path: "/x" }, derived: { transcript: "transcript.json" }, status: "ready", tags: [], createdAt: new Date().toISOString() });
    app.store.saveProject();
    const main = [{ op: "add_track", kind: "video", role: "main", name: "Main" }, { op: "add_clip", track: "Main", clip: { type: "media", assetId: "a_fix", start: 0, duration: 60 } }];
    expect((await call("POST", "/edit", { ops: main })).status).toBe(200);
    const captionWords = () => app.store.montage.tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === "captions" ? c.words.map((w) => w.text) : []));
    await tool("captions", {});
    expect(captionWords()).toContain("aile,");
    expect(await tool("fix_words", { fixes: [{ find: "aile", replace: "reel" }] })).toContain("1 word(s) fixed in the transcript (f21); captions updated");
    expect(captionWords()).toContain("reel,");
    expect(app.store.transcript("a_fix")!.words[2]!.text).toBe("reel,");
    expect(app.store.asset("a_fix")!.wordFixes).toEqual([{ at: 0.7, was: "aile,", text: "reel," }]);
    await tool("captions", {}); // made again from the transcript
    expect(captionWords()).toContain("reel,");
    expect(captionWords()).not.toContain("aile,");
  });
});

describe("memory files", () => {
  const m = tempDir("cezane-memory-");
  afterAll(() => m.cleanup());
  const file = join(m.dir, "Mémoire.md");

  test("Claude's lines go to « Retenu par Claude », added once, removed by their text; consignes are spared", () => {
    editMemory(file, "project", { add: ["Pas d'emoji"], kind: "consigne" }, "Démo");
    editMemory(file, "project", { add: ["Pas d'emoji", "- Ton calme", "Public : développeurs"] }, "Démo");
    const r = editMemory(file, "project", { add: ["Titres en bas"], remove: ["Ton calme", "emoji"] }, "Démo");
    expect(r.removed).toBe(1);
    expect(r.spared).toBe(1); // "Pas d'emoji" is the user's
    const text = readFileSync(file, "utf8");
    expect(text).toStartWith("# Mémoire · Démo");
    expect(text.match(/Pas d'emoji/g)!.length).toBe(1);
    expect(readSections(file)).toEqual({ consignes: "- Pas d'emoji", retenu: "- Public : développeurs\n- Titres en bas" });
    // Asked by the user: kind consigne removes it.
    expect(editMemory(file, "project", { remove: ["emoji"], kind: "consigne" }, "Démo").sections.consignes).toBe("");
  });

  test("a file from before the sections keeps its lines as consignes, and gets the new header on the next write", () => {
    writeFileSync(file, "# Mémoire de Claude · Démo\n\nCe que Claude retient sur ce projet. Tu peux modifier ce fichier.\n\n- Jamais sur le visage\n");
    editMemory(file, "project", { add: ["Aime les coupes sèches"] }, "Démo");
    expect(readSections(file)).toEqual({ consignes: "- Jamais sur le visage", retenu: "- Aime les coupes sèches" });
    expect(readFileSync(file, "utf8")).not.toContain("Mémoire de Claude");
  });

  test("the user's edit from the home tab: Claude's lines written meanwhile are merged in, not lost", () => {
    writeFileSync(file, "");
    const base = putMemory(file, "project", { consignes: "- a", retenu: "" }, "Démo");
    editMemory(file, "project", { add: ["vu par Claude"] }, "Démo");
    const saved = putMemory(file, "project", { consignes: "- a\n- b", retenu: "", base }, "Démo");
    expect(saved).toEqual({ consignes: "- a\n- b", retenu: "- vu par Claude" });
    expect(readSections(file)).toEqual(saved);
  });

  test("the prompt labels the sections and sends a rule saved in both files once", () => {
    // Never the real ~/Cezane: the preload (packages/server/bunfig.toml) points CEZANE_HOME at a temp folder.
    const home = process.env.CEZANE_HOME;
    if (!home) throw new Error("run the tests from packages/server");
    mkdirSync(home, { recursive: true });
    const global = join(home, "Mémoire.md");
    writeFileSync(global, "");
    writeFileSync(file, "");
    editMemory(file, "project", { add: ["Pas de serif", "Le public : des indés"], kind: "consigne" }, "Démo");
    editMemory(global, "global", { add: ["Pas de serif"], kind: "consigne" });
    const prompt = memoryPrompt(m.dir);
    expect(prompt.match(/Pas de serif/g)!.length).toBe(1);
    expect(prompt).toContain("## All the user's videos (global)\n### Consignes (the user's: follow them; remove or change one only when they ask)\n- Pas de serif");
    expect(prompt).toContain("## This project\n### Consignes (the user's: follow them; remove or change one only when they ask)\n- Le public : des indés");
    expect(prompt).not.toContain("# Mémoire");
    rmSync(global);
  });
});

describe("comments made before 2026-11-30", () => {
  test("the thread becomes the text and the note; fixed and validated are done, the rest goes back to send", () => {
    const at = "2026-11-29T00:00:00Z";
    const fixed = legacyComment({ id: "k1", status: "validated", thread: [{ author: "user", text: "Titre", at }, { author: "claude", text: "Avancé", at }], fixedAt: 4 });
    expect(fixed).toEqual({ id: "k1", status: "done", text: "Titre", note: "Avancé", doneAt: 4 });
    const reopened = legacyComment({ id: "k2", status: "reopened", thread: [{ author: "user", text: "Plus gros", at }, { author: "claude", text: "120 px", at }, { author: "user", text: "Encore", at }] });
    expect(reopened).toEqual({ id: "k2", status: "draft", text: "Plus gros\nEncore", note: "120 px" });
  });
});
