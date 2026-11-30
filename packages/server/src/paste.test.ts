import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Asset, Comment } from "@cezane/core";
import { png, StillWorker, tempDir, until } from "../test/helpers";
import type { Cezane } from "./app";
import { startHttp } from "./http";
import { Hub } from "./hub";
import { fileNameFor } from "./layout";

const t = tempDir("cezane-paste-");

describe("pasting images and files into comments and the Claude tab", () => {
  const port = 53_000 + Math.floor(Math.random() * 2000);
  const base = `http://127.0.0.1:${port}`;
  let hub: Hub;
  let server: ReturnType<typeof startHttp>;
  let app: Cezane;
  let pid: string;
  const oldPath = process.env.PATH;
  const calls = join(t.dir, "calls");
  const stdins = join(t.dir, "stdin");
  let n = 0;
  const ids: Record<string, string> = {};

  const call = async <T>(method: string, path: string, body?: unknown) => {
    const form = body instanceof FormData;
    const r = await fetch(`${base}/api/p/${pid}${path}`, { method, headers: form || body === undefined ? undefined : { "Content-Type": "application/json" }, body: form ? body : body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: (r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as T };
  };
  const paste = async (files: { path: string; name: string }[], paths: string[] = []) => {
    const fd = new FormData();
    for (const f of files) fd.append("file", new File([readFileSync(f.path)], f.name, { type: "image/png" }));
    for (const p of paths) fd.append("path", p);
    const r = await call<Asset[]>("POST", "/paste", fd);
    expect(r.status).toBe(200);
    return r.data;
  };
  /** Runs one send; gives the message Claude got on stdin (text and images). */
  const send = async (path: string, body: unknown) => {
    expect((await call("POST", `/claude/${path}`, body)).status).toBe(200);
    await until(() => existsSync(join(calls, String(n + 1))) && !app.claude.running && !app.state().claude.running, 10_000, "claude ends");
    n += 1;
    const raw = readFileSync(join(stdins, String(n)), "utf8").trim();
    const content = (JSON.parse(raw) as { message: { content: ({ type: "text"; text: string } | { type: "image" })[] } }).message.content;
    return { text: content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n"), images: content.filter((c) => c.type === "image").length };
  };
  const pasted = () => readdirSync(join(app.store.dir, "Collés")).sort();

  beforeAll(async () => {
    // A fake `claude`: records its arguments and what it got on stdin (the message with images).
    const bin = join(t.dir, "bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(calls, { recursive: true });
    mkdirSync(stdins, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh
i=$(ls '${calls}' | wc -l | tr -d ' '); i=$((i+1))
cat > '${stdins}'/$i
printf '%s\\n' "$@" > '${calls}'/$i
echo '{"type":"result","is_error":false,"result":"ok"}'
`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:${oldPath}`;
    hub = new Hub({ port, home: join(t.dir, "Cezane"), demos: false, watch: false, worker: new StillWorker() });
    server = startHttp(hub, port);
    pid = hub.create("Collage").id;
    app = hub.get(pid);
    await png(join(t.dir, "red.png"), "red");
    await png(join(t.dir, "maquette accueil.png"), "blue");
    await png(join(t.dir, "green.png"), "green");
    await png(join(t.dir, "yellow.png"), "yellow");
  });
  afterAll(async () => {
    process.env.PATH = oldPath;
    server.stop(true);
    await hub.stop();
    t.cleanup();
  });

  test("a clipboard image goes into Collés/ as colle-01.png; pasted again, it is the same asset", async () => {
    const [a] = await paste([{ path: join(t.dir, "red.png"), name: "image.png" }]);
    expect(a!.file).toBe("Collés/colle-01.png");
    expect(a!.provenance).toEqual({ type: "pasted", from: "clipboard", target: "colle-01.png" });
    const [again] = await paste([{ path: join(t.dir, "red.png"), name: "image.png" }]);
    expect(again!.id).toBe(a!.id);
    expect(pasted()).toEqual(["colle-01.png"]);
    ids.red = a!.id;
  });

  test("a file dropped from the Finder is linked into Collés/ under its own name", async () => {
    const [a] = await paste([], [join(t.dir, "maquette accueil.png")]);
    expect(a!.file).toBe("Collés/maquette accueil.png");
    expect(a!.provenance).toMatchObject({ type: "pasted", from: "file" });
    expect(existsSync(join(t.dir, "maquette accueil.png"))).toBe(true); // the original stays where it was
    ids.blue = a!.id;
  });

  test("a comment carries its attachments to Claude: listed in its dossier, one image each in the message", async () => {
    const anchor = { kind: "montage", montageId: app.store.activeId, frame: 0 };
    const c = (await call<Comment>("POST", "/comments", { anchor, text: "mets cette image en fond, comme sur https://x.com/a/status/1", attachments: [ids.red, ids.blue, "a_unknown"] })).data;
    expect(c.attachments).toEqual([ids.red!, ids.blue!]);
    const m = await send("send", { commentIds: [c.id] });
    expect(m.images).toBe(2);
    expect(m.text).toContain("attached (assets in Collés/, images below):");
    expect(m.text).toContain(`${ids.red} "colle-01" image 32x32`);
    expect(m.text).toContain("Collés/maquette accueil.png");
    expect(m.text).toContain(`images in order: 1) #${c.n} attachment ${ids.red}; 2) #${c.n} attachment ${ids.blue}`);
    expect(m.text).toContain("https://x.com/a/status/1"); // a link stays in the text
  });

  test("an instruction in the Claude tab carries what was pasted with it", async () => {
    const m = await send("ask", { text: "Ajoute ça en intro", attachments: [ids.blue] });
    expect(m.images).toBe(1);
    expect(m.text).toContain("Attached by the user (assets in Collés/, images below):");
    expect(m.text).toContain(ids.blue);
  });

  test("a comment not sent yet loses an attachment: its file and asset go, unless something else uses it", async () => {
    const [green] = await paste([{ path: join(t.dir, "green.png"), name: "image.png" }]);
    const anchor = { kind: "montage", montageId: app.store.activeId, frame: 0 };
    const c = (await call<Comment>("POST", "/comments", { anchor, text: "à voir", attachments: [green!.id, ids.red] })).data;
    // The red image is also on the comment sent before: it stays.
    const r = await call<Comment>("PATCH", `/comments/${c.id}`, { attachments: [] });
    expect(r.status).toBe(200);
    expect(r.data.attachments).toBeUndefined();
    await until(() => !app.store.asset(green!.id), 5000, "the green image goes");
    expect(app.store.asset(ids.red!)).toBeDefined();
    expect(pasted()).toEqual(["colle-01.png", "maquette accueil.png"]);
  });

  test("a deleted draft takes its pasted files with it, except one the montage uses", async () => {
    const [yellow] = await paste([{ path: join(t.dir, "yellow.png"), name: "jaune.png" }]);
    expect(yellow!.file).toBe("Collés/jaune.png");
    const track = app.store.reel().montage.tracks[0]!.id;
    expect((await call("POST", "/edit", { ops: [{ op: "add_clip", track, clip: { type: "media", assetId: yellow!.id, start: 0, duration: 30 } }] })).status).toBe(200);
    const anchor = { kind: "montage", montageId: app.store.activeId, frame: 900 };
    const c = (await call<Comment>("POST", "/comments", { anchor, text: "plus grand", attachments: [yellow!.id] })).data;
    expect((await call("DELETE", `/comments/${c.id}`)).status).toBe(200);
    await app.discardPasted([yellow!.id]); // what the route started, awaited here
    expect(app.store.asset(yellow!.id)).toBeDefined();
    expect(pasted()).toContain("jaune.png");
  });

  test("a video downloaded from a link is named after the URL when it has no readable name", () => {
    const name = fileNameFor({ name: undefined, provenance: { type: "pasted", from: "link", target: "https://www.tiktok.com/@raroque/video/7311" } }, ".mp4", join(t.dir, "nowhere"));
    expect(name).toBe("tiktok-com-raroque-video-7311-01.mp4");
  });
});
