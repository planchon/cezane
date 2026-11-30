import type { ExportRecord } from "@cezane/core";
import { CircleAlert, CircleCheck, Clapperboard, Download, Folder, Loader2, Play, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fileUrl } from "../api";
import { playhead, useApp } from "../store";
import { exportReel } from "../ui/actions";
import { clockShort, relTime } from "../ui/format";
import { FailureCard } from "../ui/RenderFailure";
import { toast } from "../ui/toast";

const ZONES_KEY = "cezane.export.tiktokZones";
const PREVIEW_H = 533; // 300 px wide for 9:16, as in the mockup

function loadFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

function saveFlag(key: string, v: boolean) {
  try {
    localStorage.setItem(key, v ? "1" : "0");
  } catch {
    // storage unavailable: the toggle isn't remembered
  }
}

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "cezane";

/** Export: the exported video with the TikTok interface zones, and the export/download card. */
export function ExportView() {
  const { state } = useApp();
  const record = state?.export;
  const dims = { ...(state?.montage.settings ?? { width: 1080, height: 1920, fps: 30 }) };
  const aspect = dims.width / dims.height;
  const vertical = Math.abs(aspect - 9 / 16) < 0.02;
  const [zones, setZones] = useState(() => loadFlag(ZONES_KEY, true));
  const w = Math.round(Math.min(PREVIEW_H * aspect, 480));
  const h = Math.round(w / aspect);

  return (
    <div className="cv export scroll">
      <div className="ex">
        <div className="ex-prev">
          <Preview record={record} w={w} h={h} zones={vertical && zones} />
          {vertical && (
            <button
              className="tgl"
              role="switch"
              aria-checked={zones}
              onClick={() => {
                setZones(!zones);
                saveFlag(ZONES_KEY, !zones);
              }}
            >
              <span className={`tg ${zones ? "on" : ""}`} />
              Zones de l'interface TikTok
            </button>
          )}
        </div>
        <ExportCard record={record} dims={dims} />
      </div>
    </div>
  );
}

function Preview({ record, w, h, zones }: { record?: ExportRecord; w: number; h: number; zones: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const file = record?.file;

  // Space plays/pauses the preview (the montage view's transport keys are not mounted here).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " || (e.target as HTMLElement).closest("input, textarea, select, button") || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  return (
    <div className="fr ex-fr" style={{ width: w, height: h }}>
      {file ? (
        <>
          <video
            // A new export is a new file at the same path: reload it.
            key={`${file}@${record?.createdAt}`}
            ref={video}
            src={`${fileUrl(file)}?t=${encodeURIComponent(record?.createdAt ?? "")}`}
            playsInline
            preload="auto"
            onClick={toggle}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            // Open on the frame the timeline was showing.
            onLoadedMetadata={(e) => {
              const f = playhead.get();
              if (f > 0 && record) e.currentTarget.currentTime = Math.min(e.currentTarget.duration, (f + 0.5) / record.fps);
            }}
          />
          {!playing && (
            <button className="ex-play" onClick={toggle} title="Lire (espace)">
              <Play size={16} />
            </button>
          )}
        </>
      ) : (
        <div className="ex-empty">{record?.status === "rendering" ? `Export… ${Math.round(record.progress * 100)} %` : record?.status === "error" ? "L'export n'a pas pu se faire" : "Pas encore exporté"}</div>
      )}
      {zones && (
        <div className="safe" aria-hidden="true">
          <i className="z-top" />
          <i className="z-bottom" />
          <i className="z-right" />
        </div>
      )}
    </div>
  );
}

function ExportCard({ record, dims }: { record?: ExportRecord; dims: { width: number; height: number; fps: number } }) {
  const { state } = useApp();
  const rendering = record?.status === "rendering";
  const ready = record?.file ? record : undefined;
  const size = useFileSize(ready?.file, ready?.createdAt);
  const name = ready ? `${slug(state?.montage.name || state?.project.name || "cezane")}.mp4` : "";

  const facts = !record
    ? "Ce montage n'a pas encore été exporté. Le lecteur le montre tel quel : l'export ne sert qu'à publier."
    : record.status === "rendering"
      ? `Export en cours · ${Math.round(record.progress * 100)} %`
      : record.status === "error"
        ? `Export échoué ${relTime(record.createdAt)}`
        : [`Exporté ${relTime(record.createdAt)}`, clockShort(record.durationFrames, record.fps), `${dims.width}×${dims.height}`, `${record.fps} i/s`, record.renderSeconds ? `en ${Math.round(record.renderSeconds)} s` : undefined]
            .filter(Boolean)
            .join(" · ");

  return (
    <div className="card13 ex-card">
      <div className="sec">
        <div className="sh">Export</div>
        <div className="pad c2">{facts}</div>
      </div>
      <div className="sec">
        <div className="sh">État</div>
        <ExportState record={record} />
      </div>
      <div className="sec last">
        <div className="sh">Fichier</div>
        <div className="pad ex-file" title={ready && state ? `${state.dir}/${ready.file}` : undefined}>
          <Folder size={16} />
          <span className="ell">{ready?.file ?? "—"}</span>
          {size && <span className="c3">{size}</span>}
        </div>
        <div className="pad ex-acts">
          <button className="btn lg" disabled={!state || rendering} onClick={() => void exportReel()} title="Exporter le montage en pleine résolution (remplace l'export précédent)">
            {rendering ? <Loader2 size={16} className="spin" /> : <Clapperboard size={16} />}
            {rendering ? "Export…" : "Exporter"}
          </button>
          {ready ? (
            <a className="btn pri lg" href={fileUrl(ready.file!)} download={name} onClick={() => toast(`${name} : téléchargement lancé`)} title={`Télécharger ${name}`}>
              <Download size={16} />
              Télécharger le .mp4
            </a>
          ) : (
            <button className="btn pri lg" disabled>
              <Download size={16} />
              Télécharger le .mp4
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Where the export stands against the montage being edited. */
function ExportState({ record }: { record?: ExportRecord }) {
  const { state } = useApp();
  if (!record)
    return (
      <div className="pad ex-st">
        <CircleAlert size={16} className="c3" />
        Rien d'exporté : clique sur « Exporter » quand le montage te va.
      </div>
    );
  if (record.status === "rendering")
    return (
      <div className="pad">
        <div className="ex-st">
          <Loader2 size={16} className="spin" />
          Export en cours
          <span className="c2 r">{Math.round(record.progress * 100)} %</span>
        </div>
        <div className="bar">
          <i style={{ width: `${Math.max(2, record.progress * 100)}%` }} />
        </div>
      </div>
    );
  if (record.status === "error")
    return (
      <div className="pad">
        <FailureCard record={record} />
      </div>
    );
  if (state && state.revision !== record.revision)
    return (
      <div className="pad ex-st">
        <TriangleAlert size={16} className="warn" />
        Le montage a changé depuis l'export.
      </div>
    );
  return (
    <div className="pad ex-st">
      <CircleCheck size={16} className="ok" />À jour avec le montage.
    </div>
  );
}

/** "38,2 Mo" from a HEAD request on the file, once per export. */
function useFileSize(file?: string, at?: string): string | undefined {
  const [size, setSize] = useState<string>();
  useEffect(() => {
    setSize(undefined);
    if (!file) return;
    let alive = true;
    fetch(fileUrl(file), { method: "HEAD" })
      .then((r) => {
        const n = Number(r.headers.get("content-length"));
        if (alive && r.ok && n > 0) setSize(`${(n / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [file, at]);
  return size;
}
