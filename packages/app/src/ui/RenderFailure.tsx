import type { ExportRecord, Montage, RenderFailure } from "@cezane/core";
import { CircleAlert, CirclePause, Clapperboard, Copy, FileX2, FolderSearch, Loader2, RotateCcw, Scissors, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isMock, post, scopedPath } from "../api";
import { useApp } from "../store";
import { exportReel } from "./actions";
import { askConfirm } from "./Dialog";
import { attempt, toast } from "./toast";
import "./failure.css";

/**
 * A failed export: what went wrong (classified by the server, see RenderFailure) and the action that
 * fixes it. Nothing starts on its own: the user clicks.
 *   missing     → Relier le fichier (Médias, on its folder) · Retirer le plan
 *   interrupted → Relancer l'export
 *   technical   → Réparer avec Claude (· Relancer l'export when it looks transient)
 *   always      → Voir le détail (error + end of the export log, copy)
 */

const baseName = (p: string) => p.split("/").at(-1) ?? p;
const dirOf = (p: string) => p.split("/").slice(0, -1).join("/");
const plural = (n: number, one: string, many: string) => (n > 1 ? many : one);

/** The failure of an export (an export without a classified failure only has `error`). */
export function failureOf(v: ExportRecord): RenderFailure {
  return v.failure ?? { kind: v.error === "interrupted" ? "interrupted" : "technical", message: v.error ?? "L'export a échoué." };
}

/** "fichier introuvable", "export interrompu", "échec de l'export". */
export function failureLabel(v: ExportRecord): string {
  const k = failureOf(v).kind;
  return k === "missing" ? "fichier introuvable" : k === "interrupted" ? "export interrompu" : "échec de l'export";
}

/** Clips of the montage that use an asset (media clips, graphics taking it in their props). */
function clipsUsing(m: Montage | undefined, assetIds: string[]): number {
  if (!m || !assetIds.length) return 0;
  return m.tracks.flatMap((t) => t.clips).filter((c) => {
    const json = JSON.stringify(c);
    return assetIds.some((id) => json.includes(`"${id}"`));
  }).length;
}

type Step = "retry" | "render" | "relink" | "remove" | "repair";

/** The failure card of a reel's export, in the Export view and the right panel. */
export function FailureCard({ record: v, variant = "panel", kicker = variant === "stage" }: { record: ExportRecord; variant?: "panel" | "stage"; kicker?: boolean }) {
  const { state, setUi } = useApp();
  const [busy, setBusy] = useState<Step>();
  const [detail, setDetail] = useState(false);
  const f = failureOf(v);
  const claude = state?.claude;
  const repairing = Boolean(claude?.running && claude.repairing === v.montageId);
  const claudeBusy = Boolean(claude?.running && !repairing);

  // Missing files: which are still gone, and whether the montage still uses them.
  const assets = state?.project.assets ?? [];
  const files = (f.assetIds ?? []).map((id) => {
    const a = assets.find((x) => x.id === id);
    return { id, name: a ? baseName(a.file) : id, dir: a ? dirOf(a.file) : "", back: Boolean(a && !a.missing) };
  });
  const gone = files.filter((x) => !x.back);
  const goneIds = gone.map((x) => x.id);
  const used = useMemo(() => clipsUsing(state?.montage, goneIds), [state?.montage, goneIds.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (step: Step, fn: () => Promise<unknown>) => {
    setBusy(step);
    await fn();
    setBusy(undefined);
  };
  const retry = () => run("retry", () => exportReel());
  const renderNew = retry;
  const repair = () =>
    run("repair", async () => {
      const ok = await attempt(() => post(`/api/export/repair`));
      if (ok) setUi({ panel: "claude" });
    });
  const relink = () => setUi({ view: "medias", reveal: gone[0]?.id });
  const remove = () =>
    run("remove", async () => {
      const names = gone.map((x) => x.name).join(", ");
      const yes = await askConfirm({
        title: `Retirer ${used} ${plural(used, "plan", "plans")} ?`,
        text: `${plural(used, "Le plan qui utilise", "Les plans qui utilisent")} ${names} ${plural(used, "sort", "sortent")} du montage. Le reste ne bouge pas.`,
        confirm: "Retirer",
      });
      if (!yes) return;
      const r = await attempt(() => post<{ removed: number }>(`/api/export/remove-clips`, { assetIds: goneIds }));
      if (r) toast(`${r.removed} ${plural(r.removed, "plan retiré", "plans retirés")} du montage`);
    });

  // What the card says and offers, by kind and by what changed since (file back, clips removed, Claude working).
  let icon = <CircleAlert size={16} className="err" />;
  let title = "Erreur technique";
  let text: React.ReactNode = <span className="fail-raw">{f.message}</span>;
  let actions: React.ReactNode = null;
  const btn = (step: Step, label: string, onClick: () => void, cls = "", Icon = RotateCcw, disabled = false, tip?: string) => (
    <button className={`btn ${cls}`} disabled={Boolean(busy) || disabled} onClick={onClick} title={tip}>
      {busy === step ? <Loader2 size={16} className="spin" /> : <Icon size={16} />}
      {label}
    </button>
  );

  if (repairing) {
    icon = <Loader2 size={16} className="spin cl" />;
    title = "Claude répare l'export";
    text = "Il cherche la cause dans le montage et la corrige. L'export repart dès qu'il a fini.";
    actions = (
      <button className="btn" onClick={() => setUi({ view: "timeline", panel: "claude" })}>
        <Sparkles size={16} />
        Suivre dans l'onglet Claude
      </button>
    );
  } else if (f.kind === "missing" && files.length && !gone.length) {
    icon = <RotateCcw size={16} className="ok" />;
    title = plural(files.length, "Fichier retrouvé", "Fichiers retrouvés");
    text = "Tout est de nouveau là : relance l'export.";
    actions = btn("retry", "Relancer l'export", retry, "pri");
  } else if (f.kind === "missing" && gone.length && !used) {
    icon = <Scissors size={16} className="c3" />;
    title = plural(gone.length, "Plan retiré", "Plans retirés");
    text = `Le montage n'utilise plus ${plural(gone.length, "ce fichier", "ces fichiers")}. Tu peux exporter de nouveau.`;
    actions = btn("render", "Exporter", renderNew, "pri", Clapperboard);
  } else if (f.kind === "missing") {
    icon = <FileX2 size={16} className="err" />;
    title = plural(gone.length, "Fichier introuvable", "Fichiers introuvables");
    text = (
      <>
        Le montage utilise {plural(gone.length, "un fichier supprimé ou déplacé", "des fichiers supprimés ou déplacés")} dans le Finder.
        <span className="fail-files">
          {gone.map((x) => (
            <span key={x.id} className="fail-file" title={`${x.dir}/${x.name}`}>
              <FileX2 size={12} />
              <span className="ell">{x.name}</span>
              <span className="c2 ell r">{x.dir}/</span>
            </span>
          ))}
        </span>
      </>
    );
    actions = (
      <>
        {btn("relink", plural(gone.length, "Relier le fichier", "Relier les fichiers"), relink, "pri", FolderSearch)}
        {btn("remove", `Retirer ${plural(used, "le plan", `les ${used} plans`)}`, remove, "", Scissors)}
      </>
    );
  } else if (f.kind === "interrupted") {
    icon = <CirclePause size={16} className="warn" />;
    title = "Export interrompu";
    text = "Cezane s'est fermé pendant l'export.";
    actions = btn("retry", "Relancer l'export", retry, "pri");
  } else {
    actions = (
      <>
        {btn("repair", "Réparer avec Claude", repair, "cl", Sparkles, claudeBusy, claudeBusy ? "Claude travaille déjà : attends qu'il ait fini" : "Claude lit l'erreur, corrige le montage, puis relance l'export")}
        {f.transient && btn("retry", "Relancer l'export", retry)}
      </>
    );
    text = (
      <>
        <span className="fail-raw">{f.message}</span>
        <span className="c2">{f.transient ? "Ça ressemble à un incident passager : relancer peut suffire." : "Claude peut trouver la cause dans le montage et la corriger."}</span>
      </>
    );
  }

  return (
    <div className={`fail fail-${variant}`}>
      {kicker && <div className="c2 fail-kicker">L'export n'a pas pu se faire</div>}
      <div className="fail-head">
        {icon}
        <span className="s">{title}</span>
      </div>
      <div className="fail-text">{text}</div>
      <div className="fail-acts">
        {actions}
        <button className="btn ghost fail-more" onClick={() => setDetail(true)}>
          Voir le détail
        </button>
      </div>
      {detail && <FailureDetail record={v} onClose={() => setDetail(false)} />}
    </div>
  );
}

/** "Voir le détail": the error and the end of the export log, with a copy button. */
function FailureDetail({ record: v, onClose }: { record: ExportRecord; onClose: () => void }) {
  const f = failureOf(v);
  const [log, setLog] = useState<string>();
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (isMock) return setLog(f.logTail ?? "");
    let alive = true;
    fetch(scopedPath(`/api/export/log`))
      .then((r) => (r.ok ? r.text() : (f.logTail ?? "")))
      .catch(() => f.logTail ?? "")
      .then((t) => alive && setLog(t.trimEnd().split("\n").slice(-200).join("\n")));
    return () => {
      alive = false;
    };
  }, [v.montageId, v.createdAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [log]);
  const copy = async () => {
    const text = `Cezane · export (révision ${v.revision}) · ${failureLabel(v)}\n${f.message}\n\n${log ?? ""}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement("textarea");
      t.value = text;
      document.body.append(t);
      t.select();
      document.execCommand("copy");
      t.remove();
    }
    toast("Détail copié");
  };
  return (
    <div className="dlg-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dlg pop fail-dlg" role="dialog" aria-modal="true" aria-label="Détail de l'échec de l'export" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="t13 s">Échec de l'export</div>
        <div className="fail-msg">{f.message}</div>
        <div className="c2">Fin du journal d'export</div>
        <pre ref={pre} className="fail-log scroll">
          {log === undefined ? "Chargement…" : log || "Pas de journal pour cet export."}
        </pre>
        <div className="dlg-acts">
          <button className="btn" onClick={() => void copy()}>
            <Copy size={16} />
            Copier
          </button>
          <button className="btn pri" onClick={onClose} autoFocus>
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
}

/** A toast when the export of the open reel just failed, with "Voir" (the Export view and its card). */
export function FailureToasts() {
  const { state, setUi } = useApp();
  const seen = useRef(new Map<string, string>());
  useEffect(() => {
    if (!state) return;
    const reel = `${state.projectId}/${state.montage.id}`;
    const e = state.export;
    const now = e ? `${e.createdAt}:${e.status}` : "";
    const before = seen.current.get(reel);
    seen.current.set(reel, now);
    // Failed while we watched it (the first state of a reel only remembers where it stands).
    if (before === undefined || before === now || e?.status !== "error") return;
    toast(`Export : ${failureLabel(e)}`, { label: "Voir", run: () => setUi({ view: "export" }) });
  }, [state, setUi]);
  return null;
}
