import { type MemorySections, type MemoryView, mergeMemory } from "@cezane/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, get } from "../api";
import { useProjects } from "../projects";
import { MarkdownEditor } from "../ui/MarkdownEditor";

type Status = "idle" | "saving" | "saved" | "error";

/** Equal for the file: the editor keeps its trailing newline while you type, the file does not. */
const same = (a: MemorySections, b: MemorySections) => a.consignes.trim() === b.consignes.trim() && a.retenu.trim() === b.retenu.trim();
const sections = (v: MemoryView): MemorySections => ({ consignes: v.consignes, retenu: v.retenu });
const tilde = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/)/, "~");
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const bullets = (t: string) => t.split("\n").filter((l) => /^\s*[-*]\s+\S/.test(l)).length;

/** The two sections, one tab each. */
const TABS = {
  consignes: {
    label: "Consignes",
    hint: "Ce que tu as demandé. Claude les suit et ne les retire pas sans toi.",
    placeholder: "- Pas d'emoji dans les titres\n- Les sous-titres un mot à la fois",
    claude: false,
  },
  retenu: {
    label: "Retenu par Claude",
    hint: "Ce que Claude a déduit de tes demandes. Il le tient à jour.",
    placeholder: "Rien pour l'instant. Claude écrira ici ce qu'il comprend de tes demandes et de tes commentaires.",
    claude: true,
  },
} as const;
type Tab = keyof typeof TABS;
/** The tab stays the same from one memory to the next (Cezane's, a project's). */
let lastTab: Tab = "consignes";

/**
 * Claude's memory (Cezane's, or a project's with `projectId`), one tab per section, shown as
 * rendered Markdown that is edited in place. It saves by itself as you type; what Claude writes meanwhile is merged into your text.
 * Mount it with a key per memory: unmounting saves what is left.
 */
export function MemoryEditor({ projectId }: { projectId?: string }) {
  const { onMemory } = useProjects();
  const url = `/api/memory${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`;
  const [view, setView] = useState<MemoryView>();
  const [draft, setDraft] = useState<MemorySections>();
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<Tab>(lastTab);
  const pick = (t: Tab) => {
    lastTab = t;
    setTab(t);
  };
  // What the server has: the last read or save. The draft differs from it until saved.
  const base = useRef<MemorySections | undefined>(undefined);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const saving = useRef(false);
  const reloadAfterSave = useRef(false);

  const load = useCallback(async () => {
    if (saving.current) return void (reloadAfterSave.current = true);
    try {
      const v = await get<MemoryView>(url);
      const theirs = sections(v);
      const b = base.current;
      const d = draftRef.current;
      base.current = theirs;
      setView(v);
      setDraft(!b || !d ? theirs : same(d, theirs) ? d : same(d, b) ? theirs : mergeMemory(b, d, theirs));
      setError(undefined);
    } catch (e) {
      setError(message(e));
    }
  }, [url]);

  const save = useCallback(async () => {
    const d = draftRef.current;
    const b = base.current;
    if (!d || !b || same(d, b) || saving.current) return;
    saving.current = true;
    setStatus("saving");
    try {
      const v = await api<MemoryView>("PUT", url, { ...d, base: b });
      const saved = sections(v);
      base.current = saved;
      setView(v);
      // Typed during the save: keep it, with what the merge brought. Else take the merge only if it brought something.
      const now = draftRef.current ?? d;
      setDraft(now !== d ? mergeMemory(d, now, saved) : same(saved, d) ? d : saved);
      setStatus("saved");
      setError(undefined);
    } catch (e) {
      setStatus("error");
      setError(message(e));
    } finally {
      saving.current = false;
      if (reloadAfterSave.current) {
        reloadAfterSave.current = false;
        void load();
      }
    }
  }, [url, load]);

  useEffect(() => {
    void load();
  }, [load]);

  // Claude (or another window) changed this memory; a reconnection reloads every memory.
  useEffect(() => onMemory((e) => (!e || (projectId ? e.projectId === projectId : e.scope === "global")) && void load()), [onMemory, projectId, load]);

  // Saves 700 ms after the last keystroke (again after a save if you kept typing), and when leaving.
  useEffect(() => {
    if (!draft || !base.current || same(draft, base.current) || status === "saving") return;
    const t = setTimeout(() => void save(), 700);
    return () => clearTimeout(t);
  }, [draft, status, save]);
  useEffect(() => () => void save(), [save]);

  const set = (key: keyof MemorySections) => (text: string) => setDraft((d) => (d ? { ...d, [key]: text } : d));
  const dirty = draft && base.current && !same(draft, base.current);

  return (
    <div className="mm" onKeyDown={(e) => e.key === "s" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), void save())}>
      {error && !draft && <div className="mm-err">{error}</div>}
      {draft && (
        <>
          <div className="mm-tabs" role="tablist">
            {(Object.keys(TABS) as Tab[]).map((k) => {
              const n = bullets(draft[k]);
              return (
                <button key={k} role="tab" aria-selected={tab === k} className={`hm-tab ${tab === k ? "on" : ""}`} onClick={() => pick(k)}>
                  {TABS[k].claude && <span className="av cl xs">C</span>}
                  {TABS[k].label}
                  {n > 0 && <span className="c3">{n}</span>}
                </button>
              );
            })}
          </div>
          <section className="mm-sec" role="tabpanel">
            <div className="c2">{TABS[tab].hint}</div>
            <MarkdownEditor key={tab} value={draft[tab]} onChange={set(tab)} onBlur={() => void save()} placeholder={TABS[tab].placeholder} label={TABS[tab].label} />
          </section>
          <div className="mm-foot c3">
            <span className={status === "error" ? "mm-err" : ""}>
              {status === "error" ? `Pas enregistré : ${error}` : status === "saving" || dirty ? "Enregistrement…" : status === "saved" ? "Enregistré" : "Markdown · enregistré à mesure que tu écris"}
            </span>
            {view && <span className="ell">{tilde(view.path)}</span>}
          </div>
        </>
      )}
    </div>
  );
}
