import type { ExportRecord, ReelSummary } from "@cezane/core";
import { ChartGantt, Check, ChevronDown, Images, Loader2, Palette, Pencil, Plus, Send } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useApp, type View } from "../store";
import { clockShort, relTime } from "./format";
import { failureLabel } from "./RenderFailure";
import { newReel, renameReel, selectReel } from "./projectActions";

/** Open state of a popover that closes on an outside click or Escape. */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  return { open, setOpen, ref };
}

// ───────────────────────── view switcher ─────────────────────────

const views: { id: View; label: string; Icon: typeof Send }[] = [
  { id: "timeline", label: "Timeline", Icon: ChartGantt },
  { id: "canvas", label: "Canvas", Icon: Palette },
  { id: "medias", label: "Médias", Icon: Images },
  { id: "export", label: "Export", Icon: Send },
];

/** Floating pill centred at the top of the work area: Timeline, Canvas, Médias, Export. */
export function ViewSwitcher() {
  const { ui, setUi } = useApp();
  return (
    <div className="vsw" role="tablist" aria-label="Vue">
      {views.map(({ id, label, Icon }) => (
        <button key={id} role="tab" aria-selected={ui.view === id} className={ui.view === id ? "on" : ""} onClick={() => setUi({ view: id })}>
          <Icon size={16} />
          {label}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────── reel (montage) ─────────────────────────

/**
 * Floating pill at the top-left of the work area: the selected reel and how many the project has.
 * The menu switches reel (the server selects it for the project: state, edits, renders, comments and
 * new Claude sessions follow), creates one or renames the current one.
 */
export function ReelPicker() {
  const { state } = useApp();
  const { open, setOpen, ref } = usePopover();
  if (!state) return null;
  const reels: (Pick<ReelSummary, "id" | "name" | "lastExport"> & { known?: boolean })[] = state.reels?.length
    ? state.reels.map((r) => ({ ...r, known: true }))
    : (state.project.montages.length ? state.project.montages : [state.montage]).map((m) => ({ id: m.id, name: m.name }));
  const current = state.montage;
  const n = reels.length;
  const claudeOn = state.claude.running ? (state.claude.montageId ?? current.id) : undefined;
  const run = (fn: () => unknown) => {
    setOpen(false);
    void fn();
  };
  return (
    <div className="reel" ref={ref}>
      <button className={`reel-btn ${open ? "on" : ""}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        <span className="s ell">{current.name || reels.find((r) => r.id === current.id)?.name || "Montage"}</span>
        <ChevronDown size={12} />
        <span className="c3 n">
          {n} reel{n > 1 ? "s" : ""}
        </span>
      </button>
      {open && (
        <div className="pop menu reelmenu" role="menu" style={{ top: 44, left: 0 }}>
          {reels.map((r) => {
            const on = r.id === current.id;
            const info = !r.known ? "" : r.lastExport?.status === "ready" ? (r.lastExport.upToDate ? "exporté" : "modifié") : "";
            return (
              <button key={r.id} role="menuitemradio" aria-checked={on} className="menu-item" onClick={() => run(() => !on && selectReel(r.id))}>
                <span className="chk">{on && <Check size={12} />}</span>
                <span className="ell">{r.name}</span>
                {r.id === claudeOn && <span className="cl-dot" title="Claude travaille sur ce reel" />}
                <span className="c2 r">{info}</span>
              </button>
            );
          })}
          <div className="menu-sep" />
          <button role="menuitem" className="menu-item" onClick={() => run(() => newReel())}>
            <span className="chk">
              <Plus size={12} />
            </span>
            Nouveau reel…
          </button>
          <button role="menuitem" className="menu-item" onClick={() => run(() => renameReel({ id: current.id, name: current.name }))}>
            <span className="chk">
              <Pencil size={12} />
            </span>
            Renommer « {current.name} »…
          </button>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── export ─────────────────────────

/** Where the export of the reel stands: "Exporté · à jour", "modifié depuis l'export", the progress, the failure. */
export function exportWhen(e: ExportRecord | undefined, revision: number | undefined): string {
  if (!e) return "Pas encore exporté";
  if (e.status === "rendering") return `Export ${Math.round(e.progress * 100)} %`;
  if (e.status === "error") return failureLabel(e);
  return e.revision === revision ? `Exporté ${relTime(e.createdAt)} · à jour` : `Exporté ${relTime(e.createdAt)} · modifié depuis`;
}

/** The export status, in the right panel's head: opens the Export view. */
export function ExportStatus() {
  const { state, setUi } = useApp();
  if (!state) return null;
  const e = state.export;
  return (
    <button className={`btn ghost ${e?.status === "error" ? "err" : ""}`} onClick={() => setUi({ view: "export" })} title="Voir l'export">
      {e?.status === "rendering" && <Loader2 size={12} className="spin" />}
      <span className="c2 ell">{exportWhen(e, state.revision)}</span>
    </button>
  );
}
