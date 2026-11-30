import { type ClaudeEvent, type Comment, findClip, resolveAnchor } from "@cezane/core";
import { ArrowUp, Globe, Loader2, Lock, Pencil, SlidersHorizontal, Trash2 } from "lucide-react";
import { type DragEvent, Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api, assetMedia, assetThumb, fileUrl, pasteFiles, post } from "../api";
import { claudeMade, clipIcon, clipLabel } from "../montage/clips";
import { playhead, useApp } from "../store";
import { pathForFile } from "../native";
import { exportReel } from "../ui/actions";
import { AttachmentStrip, Linked, PendingStrip, usePasted } from "../ui/attachments";
import { openPermissions as openPermissionSettings } from "../ui/Permissions";
import { ExportStatus } from "../ui/Pickers";
import { ClipProps, ReelProps } from "./ClipProps";
import { TextPanel } from "./TextPanel";
import { Resizer, usePanelSize } from "../ui/Resizer";
import { clock, pendingForClaude, shortTool, timecode } from "../ui/format";
import { attempt } from "../ui/toast";

export function RightPanel() {
  const { ui, setUi, log } = useApp();
  const waitingPermission = useMemo(() => openPermissions(log).length, [log]);
  const panel = usePanelSize("right", 300, 240, 560);
  return (
    <aside className="R" style={{ width: panel.size }}>
      <Resizer edge="left" panel={panel} />
      <PanelHead />
      <div className="tabs">
        <button className={`tab ${ui.panel === "props" ? "on" : ""}`} onClick={() => setUi({ panel: "props" })}>
          Propriétés
        </button>
        <button className={`tab ${ui.panel === "comments" ? "on" : ""}`} onClick={() => setUi({ panel: "comments" })}>
          Commentaires
        </button>
        <button className={`tab ${ui.panel === "text" ? "on" : ""}`} onClick={() => setUi({ panel: "text" })} title="Le texte du reel : couper, remettre, choisir les prises">
          Texte
        </button>
        <button className={`tab ${ui.panel === "claude" ? "on" : ""}`} onClick={() => setUi({ panel: "claude" })} title={waitingPermission ? "Claude attend une autorisation" : undefined}>
          Claude {waitingPermission > 0 && <span className="alert" />}
        </button>
      </div>
      {ui.panel === "comments" ? <CommentsPanel /> : ui.panel === "claude" ? <ClaudePanel /> : ui.panel === "text" ? <TextPanel /> : <PropertiesPanel />}
    </aside>
  );
}

/** Where the export stands, running jobs, the avatars (you, Claude with its activity), and the primary action. */
function PanelHead() {
  const { state, setUi, connected } = useApp();
  const running = state?.jobs.filter((j) => j.status === "running" || j.status === "queued") ?? [];
  const job = running[0];
  const claude = state?.claude;
  const rendering = state?.export?.status === "rendering";
  return (
    <div className="rh">
      <ExportStatus />
      <div className="sp" />
      {job && (
        <span className="jobs" title={running.map((j) => `${j.label} ${Math.round(j.progress * 100)} %`).join("\n")}>
          <span className="ring" style={{ "--p": job.progress } as React.CSSProperties} />
          {running.length > 1 && <span>{running.length}</span>}
        </span>
      )}
      <div className="avs">
        <span className="av me" title="Toi">
          P
        </span>
        <button
          className={`av cl ${claude?.running ? "busy" : ""}`}
          style={!connected ? { background: "var(--text-3)" } : undefined}
          onClick={() => setUi({ panel: "claude" })}
          title={!connected ? "Serveur injoignable" : claude?.running ? `Claude travaille · ${claude.task ?? ""}` : "Claude est disponible"}
        >
          C
        </button>
      </div>
      <button className="btn pri" disabled={!state || rendering} onClick={() => void exportReel()} title="Exporter le montage en pleine résolution dans Exports/ (remplace l'export précédent)">
        {rendering && <Loader2 size={12} className="spin" />}
        Exporter
      </button>
    </div>
  );
}

// ───────────────────────── comments ─────────────────────────

function CommentsPanel() {
  const { state } = useApp();
  // Handled comments leave the app (Claude keeps them in its context): only these two groups.
  const comments = state?.comments ?? [];
  const pending = pendingForClaude(comments);
  const withClaude = comments.filter((c) => c.status === "sent");
  const n = pending.length;
  return (
    <>
      <div className="rp-body scroll">
        {!comments.length && (
          <div className="empty" style={{ paddingTop: 12 }}>
            Aucun commentaire. Choisis l'outil Commentaire (C) : clic sur l'image pour une épingle, glisser pour une zone, glisser sur la règle pour une plage. Une fois traités par Claude, les commentaires disparaissent.
          </div>
        )}
        {pending.length > 0 && <Group title="À envoyer" items={pending} />}
        {withClaude.length > 0 && <Group title="Chez Claude" items={withClaude} />}
      </div>
      <div className="rp-foot">
        <button
          className="btn pri lg block"
          disabled={!n || state?.claude.running}
          onClick={() => attempt(() => post("/api/claude/send", { commentIds: pending.map((c) => c.id) }), "Envoyé à Claude")}
        >
          {state?.claude.running
            ? `Claude travaille… (${n} en attente)`
            : n
              ? `Envoyer ${n} commentaire${n > 1 ? "s" : ""} à Claude`
              : "Envoyer à Claude"}
        </button>
      </div>
    </>
  );
}

function Group({ title, items }: { title: string; items: Comment[] }) {
  return (
    <div>
      <div className="sh light">
        {title} · {items.length}
      </div>
      {items.map((c, i) => (
        <CommentItem key={c.id} c={c} first={i === 0} />
      ))}
    </div>
  );
}

function CommentItem({ c, first }: { c: Comment; first: boolean }) {
  const { ui, setUi, state } = useApp();
  const montage = state?.montage;
  const [editing, setEditing] = useState<string>();
  const ref = useRef<HTMLDivElement>(null);
  const active = ui.commentId === c.id;
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);

  const fps = montage?.settings.fps ?? 30;
  const a = c.anchor;
  let where = "";
  let target: number | undefined;
  let removed = false;
  if (a.kind === "montage") {
    const r = montage ? resolveAnchor(a, montage) : { frame: a.frame, frameEnd: a.frameEnd, status: "same" as const };
    removed = r.status === "removed";
    target = r.frame;
    where = `${clock(r.frame, fps)}${r.frameEnd !== undefined ? ` → ${clock(r.frameEnd, fps)}` : ""}${a.region ? " · zone" : a.pin ? " · épingle" : ""}`;
  } else where = "Rushes · élément";
  const draft = c.status === "draft";

  const focus = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, input, textarea, a")) return;
    setUi(a.kind === "canvas" ? { commentId: c.id, view: "canvas" } : { commentId: c.id, view: "timeline" });
    if (target !== undefined && !removed) playhead.seek(target);
  };
  const save = () => {
    const t = editing?.trim();
    if (t && t !== c.text) attempt(() => api("PATCH", `/api/comments/${c.id}`, { text: t }));
    setEditing(undefined);
  };
  // A comment not sent yet takes more images (⌘V while editing, or a drop on it) and loses some.
  const attachments = c.attachments ?? [];
  const setAttachments = (ids: string[]) => attempt(() => api("PATCH", `/api/comments/${c.id}`, { attachments: ids }));
  const attach = async (files: File[]) => {
    const items = files.filter((f) => /^(image|video|audio)\//.test(f.type)).map((file) => ({ file, path: pathForFile(file) }));
    if (!items.length) return false;
    const added = await attempt(() => pasteFiles(items));
    if (added?.length) await setAttachments([...attachments, ...added.map((x) => x.id)]);
    return true;
  };
  const dropProps = draft
    ? {
        onDragOver: (e: DragEvent) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        },
        onDrop: (e: DragEvent) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          void attach([...e.dataTransfer.files]);
        },
      }
    : {};

  return (
    <div ref={ref} className={`cmt ${active ? "on" : ""} ${first ? "cmt-group-first" : ""}`} onClick={focus} style={first && active ? { paddingTop: 12 } : undefined} {...dropProps}>
      <div className="msg">
        <span className={`av ${draft ? "me" : "cl"}`}>{draft ? "P" : "C"}</span>
        <div className="body">
          <div className="who">
            <span className="s">#{c.n}</span>
            <span className="c2 ell">
              {where}
              {removed && " · passage supprimé"}
            </span>
          </div>
          {editing !== undefined ? (
            <textarea
              className="field"
              rows={2}
              autoFocus
              value={editing}
              onChange={(e) => setEditing(e.target.value)}
              onPaste={(e) => {
                const files = [...e.clipboardData.files];
                if (files.length) {
                  e.preventDefault();
                  e.stopPropagation();
                  void attach(files);
                }
              }}
              onBlur={save}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  save();
                } else if (e.key === "Escape") setEditing(undefined);
              }}
            />
          ) : (
            <div className="txt" onDoubleClick={draft ? () => setEditing(c.text) : undefined} title={draft ? "Double-clic pour modifier" : undefined}>
              <Linked text={c.text} />
            </div>
          )}
          {/* Claude sent it back (refused, impossible): why, in one line. */}
          {draft && c.note && <div className="c2 cmt-note">Claude : {c.note}</div>}
          <AttachmentStrip ids={attachments} onRemove={draft ? (id) => setAttachments(attachments.filter((x) => x !== id)) : undefined} />
        </div>
      </div>
      <div className="extra">
        {c.snapshot && (
          <div className="snap">
            <img src={fileUrl(c.snapshot)} alt="Image commentée" onError={(e) => (e.currentTarget.style.display = "none")} />
          </div>
        )}
        {draft && (
          <div className="acts">
            <button className="btn ghost" onClick={() => setEditing(c.text)}>
              <Pencil size={12} /> Modifier
            </button>
            <button className="btn ghost" onClick={() => attempt(() => api("DELETE", `/api/comments/${c.id}`))}>
              <Trash2 size={12} /> Supprimer
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── Claude ─────────────────────────

function openPermissions(log: ClaudeEvent[]) {
  const done = new Set(log.filter((e) => e.kind === "permission_done").map((e) => e.permissionId));
  return log.filter((e) => e.kind === "permission" && !done.has(e.permissionId));
}

const summarize = (tool: string | undefined, input: unknown): string => {
  const i = (input ?? {}) as Record<string, any>;
  switch (shortTool(tool)) {
    case "edit": {
      const ops: any[] = Array.isArray(i.ops) ? i.ops : [];
      return `${ops.length} opération${ops.length > 1 ? "s" : ""} : ${[...new Set(ops.map((o) => o.op))].join(", ")}`;
    }
    case "look":
      return i.frames ? `frames ${[].concat(i.frames).join(", ")}${i.region ? " · zoom" : ""}` : JSON.stringify(i).slice(0, 80);
    case "comment_context":
      return [].concat(i.ids ?? i.id ?? []).join(", ");
    case "resolve":
      return `${i.commentId ?? ""}${i.done === false ? " renvoyé" : ""} · ${String(i.note ?? "").slice(0, 80)}`;
    case "memory": {
      const where = i.scope === "global" ? "toutes les vidéos" : i.scope === "both" ? "ce projet et toutes les vidéos" : "ce projet";
      const add = [].concat(i.add ?? []).join(" · ");
      const rm = [].concat(i.remove ?? []).join(" · ");
      const what = i.kind === "consigne" ? "consigne" : "retenu";
      return [add && `${what} pour ${where} : ${add}`, rm && `oublié : ${rm}`].filter(Boolean).join(" ; ").slice(0, 160) || `relu (${where})`;
    }
    case "generate":
      return `${i.model ?? ""} · ${String(i.prompt ?? "").slice(0, 70)}`;
    case "transcript":
      return i.assetId ?? `${i.start ?? ""}–${i.end ?? ""}`;
    case "takes":
      return Array.isArray(i.propose) ? `${i.propose.length} groupe(s) de prises proposé(s)` : "";
    case "import":
      return `${[].concat(i.paths ?? []).length} fichier(s)`;
    case "Bash":
      return String(i.command ?? "");
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return String(i.file_path ?? i.notebook_path ?? "").replace(/^\/Users\/[^/]+(?=\/)/, "~");
    case "Glob":
    case "Grep":
      return `${i.pattern ?? ""}${i.path ? ` · ${String(i.path).replace(/^\/Users\/[^/]+(?=\/)/, "~")}` : ""}`;
    case "WebFetch":
      return String(i.url ?? "");
    case "WebSearch":
      return String(i.query ?? "");
    default: {
      const s = JSON.stringify(i);
      return s === "{}" ? "" : s.slice(0, 90);
    }
  }
};

export function ClaudePanel() {
  const { log, state, ui } = useApp();
  const [text, setText] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const running = state?.claude.running;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [log.length]);

  // Pair each tool call with its result (next result of the same tool).
  const items = useMemo(() => {
    const used = new Set<string>();
    const done = new Map(log.filter((e) => e.kind === "permission_done").map((e) => [e.permissionId, e]));
    return log
      .filter((e) => e.kind !== "tool_result" && e.kind !== "permission_done")
      .map((e) => {
        if (e.kind !== "tool") return { e, done: e.kind === "permission" ? done.get(e.permissionId) : undefined };
        const idx = log.indexOf(e);
        const res = log.slice(idx + 1).find((r) => r.kind === "tool_result" && r.tool === e.tool && !used.has(r.id));
        if (res) used.add(res.id);
        return { e, res };
      });
  }, [log]);

  // With where the user is: "this title", "here" mean the playhead and the selected clip.
  const pasted = usePasted();
  const [sending, setSending] = useState(false);
  const ask = async () => {
    if (!text.trim() || sending) return;
    const clipId = ui.selection?.kind === "clip" ? ui.selection.id : undefined;
    setSending(true);
    const attachments = await attempt(() => pasted.upload());
    setSending(false);
    if (!attachments) return;
    const ok = await attempt(() => post("/api/claude/ask", { text: text.trim(), frame: playhead.get(), clipId, attachments }));
    if (ok) {
      setText("");
      pasted.clear();
    }
  };
  const conversation = state?.claude.conversation;

  return (
    <>
      <div className="sec">
        <div className="sh">
          <span className={`av cl xs ${running ? "busy" : ""}`}>C</span>
          {running ? "Claude travaille" : "Claude attend"}
          <span className="r">
            <ModelPicker value={state?.claude.model} field="model" title="Le modèle des sessions de montage" />
            <button className="ib" onClick={openPermissionSettings} title="Autorisations de Claude" aria-label="Autorisations de Claude">
              <SlidersHorizontal size={14} />
            </button>
            <button
              className="ib"
              onClick={() => attempt(() => post("/api/chrome/login"), "Connecte-toi dans la fenêtre Chrome, puis ferme-la")}
              title="Se connecter aux sites (X, Instagram, LinkedIn) dans le Chrome de Cezane : Claude peut alors capturer les posts et télécharger leurs vidéos"
              aria-label="Se connecter aux sites"
            >
              <Globe size={14} />
            </button>
            {running && (
              <button className="btn" style={{ marginLeft: 4 }} onClick={() => attempt(() => post("/api/claude/stop"))}>
                Arrêter
              </button>
            )}
          </span>
        </div>
        <div className="pad c2">{state?.claude.task ?? "Commente la vidéo ou écris une consigne."}</div>
        <div className="pad c2 conv">
          Prises en double
          <ModelPicker value={state?.claude.takesModel} field="takesModel" title="Le modèle de la passe qui cherche les prises en double" />
        </div>
        {conversation && !running && (
          <div className="pad c2 conv">
            Session de montage · {conversation.sends} envoi{conversation.sends > 1 ? "s" : ""} depuis {new Date(conversation.startedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
            <button className="btn ghost" onClick={() => attempt(() => post("/api/claude/new-conversation"), "Nouvelle session au prochain envoi")} title="Claude repart d'une conversation neuve au prochain envoi, avec sa mémoire. Une session se termine aussi après une heure sans envoi.">
              Nouvelle session
            </button>
          </div>
        )}
      </div>
      <div className="rp-body scroll">
        <div className="feed">
          {!items.length && <div className="c2" style={{ paddingTop: 12 }}>Aucune activité pour l'instant.</div>}
          {items.map(({ e, res, done }) => (
            <Fragment key={e.id}>
              <Event e={e} res={res} done={done} />
            </Fragment>
          ))}
          <div ref={bottom} />
        </div>
      </div>
      <div style={{ padding: 8, borderTop: "1px solid var(--border)" }}>
        <div className="ask-wrap" onDragOver={pasted.onDragOver} onDrop={pasted.onDrop}>
          <PendingStrip items={pasted.items} onRemove={pasted.remove} />
          <div className="ask">
            <textarea
              rows={2}
              placeholder="Demander une modification à Claude…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={pasted.onPaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void ask();
                }
              }}
            />
            <button className="send" disabled={!text.trim() || sending} onClick={() => void ask()} title="Envoyer à Claude">
              <ArrowUp size={14} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

const MODELS = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

/** A Claude model, saved in the project (the next send uses it; a session going on keeps its conversation). */
function ModelPicker({ value, field, title }: { value?: string; field: "model" | "takesModel"; title: string }) {
  const known = MODELS.some((m) => m.id === value);
  return (
    <select className="field" value={value ?? "sonnet"} title={title} onChange={(e) => attempt(() => api("PUT", "/api/claude/models", { [field]: e.target.value }))}>
      {MODELS.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
      {!known && value && <option value={value}>{value}</option>}
    </select>
  );
}

function Event({ e, res, done }: { e: ClaudeEvent; res?: ClaudeEvent; done?: ClaudeEvent }) {
  const time = new Date(e.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  if (e.kind === "start")
    return (
      <div className="ev-sep">
        <span className="s" style={{ color: "var(--text)" }}>{e.text ?? "Nouvelle session"}</span>
        <span>{time}</span>
      </div>
    );
  if (e.kind === "end") return <div className="c2">Terminé{e.costUsd !== undefined ? ` · ${e.costUsd.toFixed(2)} $ (abonnement)` : ""}</div>;
  if (e.kind === "error") return <div className="ev-err">{e.text}</div>;
  if (e.kind === "text") return <div className="ev-text">{e.text}</div>;
  if (e.kind === "permission") {
    const answer = (body: { allow: boolean; message?: string; always?: boolean }) => attempt(() => post(`/api/claude/permission/${e.permissionId}`, body));
    const rules = e.paid ? undefined : e.alwaysRules;
    return (
      <div className="ev-perm">
        <div className="s">Autorisation demandée · {shortTool(e.tool)}</div>
        {e.text && <div>{e.text}</div>}
        <pre>{summarize(e.tool, e.input) || JSON.stringify(e.input, null, 1)}</pre>
        {done ? (
          <span className="c2">{done.ok ? (done.text?.startsWith("Toujours") ? done.text : "Autorisé") : "Refusé"}</span>
        ) : (
          <>
            <div className="acts">
              <button className="btn pri" onClick={() => answer({ allow: true })}>
                Autoriser
              </button>
              <button className="btn" onClick={() => answer({ allow: false, message: "Refusé par l'utilisateur" })}>
                Refuser
              </button>
              {rules?.length ? (
                <button className="btn" onClick={() => answer({ allow: true, always: true })} title="Autoriser maintenant et ajouter la règle aux autorisations de Claude">
                  Toujours autoriser
                </button>
              ) : null}
            </div>
            {rules?.length ? (
              <div className="rule c2">
                <span style={{ flex: "none" }}>Toujours ajoute</span>
                <code title={rules.join("\n")}>{rules.join(", ")}</code>
              </div>
            ) : e.paid ? (
              <div className="paid">
                <Lock size={12} />
                Dépense : Claude demande à chaque fois.
              </div>
            ) : null}
          </>
        )}
      </div>
    );
  }
  return (
    <div className="ev-tool" title={res?.text ?? JSON.stringify(e.input, null, 1)}>
      <span className={`dot ${!res ? "wait" : res.ok === false ? "no" : ""}`} />
      <span className="name">{shortTool(e.tool)}</span>
      <span className="sum">{res?.ok === false && res.text ? res.text : summarize(e.tool, e.input)}</span>
    </div>
  );
}

// ───────────────────────── properties ─────────────────────────

function PropertiesPanel() {
  const { ui, state } = useApp();
  const montage = state?.montage;
  const sel = ui.selection;
  if (!state) return null;
  if (!sel)
    return (
      <div className="rp-body scroll">
        {montage && <ReelProps montage={montage} />}
        <div className="empty" style={{ paddingTop: 12 }}>
          Sélectionne un clip de la timeline pour changer sa police, sa couleur, sa position…
        </div>
      </div>
    );
  const fps = montage?.settings.fps ?? 30;

  if (sel.kind === "asset") {
    const a = state.project.assets.find((x) => x.id === sel.id);
    if (!a) return <div className="empty" style={{ paddingTop: 12 }}>Rush introuvable.</div>;
    const thumb = assetThumb(a);
    const p = a.provenance;
    const sub = [a.kind === "video" ? "vidéo" : a.kind === "audio" ? "son" : "image", a.width && `${a.width}×${a.height}`, a.fps && `${a.fps} i/s`, a.duration !== undefined && `${a.duration.toFixed(1)} s`]
      .filter(Boolean)
      .join(" · ");
    return (
      <div className="rp-body scroll">
        <div className="sec">
          <div className="sh">
            <span className="ell" style={claudeMade(a) ? { color: "var(--c-600)" } : undefined}>
              {a.name}
            </span>
          </div>
          <div className="pad c2" style={{ marginTop: -8 }}>
            {sub}
          </div>
          {(a.kind === "audio" || (a.kind === "video" && a.status === "ready") || thumb) && (
            <div className="pad" style={{ marginTop: 12 }}>
              {a.kind === "video" && a.status === "ready" ? (
                <video className="preview" src={assetMedia(a)} poster={thumb} controls muted />
              ) : a.kind === "audio" ? (
                <audio src={assetMedia(a)} controls style={{ width: "100%" }} />
              ) : (
                <img className="preview" src={thumb} alt="" />
              )}
            </div>
          )}
        </div>
        <div className="sec last">
          <div className="sh">Infos</div>
          <dl className="kv pad" style={{ margin: 0 }}>
            <dt>État</dt>
            <dd>{a.status === "error" ? <span style={{ color: "var(--red-600)" }}>{a.error}</span> : a.status === "ingesting" ? "import en cours" : "prêt"}</dd>
            <dt>Provenance</dt>
            <dd>{p.type === "import" ? `import · ${p.path}` : p.type === "capture" ? `capture ${p.source} · ${p.target}` : p.type === "pasted" ? `${p.from === "link" ? "téléchargé" : "collé"} · ${p.target}` : `${p.provider} · ${p.model}`}</dd>
            {p.type === "generated" && (
              <>
                <dt>Prompt</dt>
                <dd>{p.prompt}</dd>
                {p.cost !== undefined && (
                  <>
                    <dt>Coût</dt>
                    <dd>{p.cost.toFixed(2)} €</dd>
                  </>
                )}
              </>
            )}
            <dt>Dérivés</dt>
            <dd>{Object.keys(a.derived).join(", ") || "—"}</dd>
            <dt>Id</dt>
            <dd>{a.id}</dd>
          </dl>
        </div>
      </div>
    );
  }

  const hit = montage ? findClip(montage, sel.id) : undefined;
  if (!hit) return <div className="empty" style={{ paddingTop: 12 }}>Clip introuvable dans le montage.</div>;
  const c = hit.clip;
  const asset = c.type === "media" ? state.project.assets.find((a) => a.id === c.assetId) : undefined;
  const Icon = clipIcon(c, hit.track, asset);
  const tone = c.type === "graphic" ? "var(--p-600)" : claudeMade(asset) ? "var(--c-600)" : undefined;
  return (
    <div className="rp-body scroll">
      <div className="sec">
        <div className="sh">
          <Icon size={16} style={tone ? { color: tone } : undefined} />
          <span className="ell" style={tone ? { color: tone } : undefined}>
            {clipLabel(c, asset)}
          </span>
        </div>
        <div className="pad c2" style={{ marginTop: -8 }}>
          Piste {hit.track.name} · {c.id}
        </div>
      </div>
      <div className="sec">
        <div className="sh">
          Temps
          <span className="r">
            <button className="btn ghost" onClick={() => playhead.seek(c.start)}>
              Aller au début
            </button>
          </span>
        </div>
        <dl className="kv pad" style={{ margin: 0 }}>
          <dt>Début</dt>
          <dd title={`frame ${c.start}`}>{timecode(c.start, fps)}</dd>
          <dt>Fin</dt>
          <dd title={`frame ${c.start + c.duration}`}>{timecode(c.start + c.duration, fps)}</dd>
          <dt>Durée</dt>
          <dd>{(c.duration / fps).toFixed(2)} s</dd>
          {c.type === "media" && (
            <>
              <dt>Source</dt>
              <dd>
                {asset?.name ?? c.assetId} à {c.srcIn.toFixed(2)} s
              </dd>
            </>
          )}
          {c.type === "captions" && (
            <>
              <dt>Mots</dt>
              <dd>{c.words.length}</dd>
            </>
          )}
        </dl>
      </div>
      {montage && <ClipProps clip={c} montage={montage} />}
    </div>
  );
}
