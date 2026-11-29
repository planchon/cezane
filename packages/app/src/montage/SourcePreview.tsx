import { fmtTime } from "@cezane/core";
import { Pause, Play, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { assetMedia } from "../api";
import { useApp } from "../store";

/** Where the rush player is (asset, seconds), for the word under the playhead in the Texte panel. */
export const sourceClock = (() => {
  let now = { assetId: "", t: -1 };
  const subs = new Set<() => void>();
  return {
    get: () => now,
    set(assetId: string, t: number) {
      now = { assetId, t };
      subs.forEach((s) => s());
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
})();

/**
 * A rush played in the stage instead of the version, from the Texte panel: no render to wait for,
 * so takes can be compared right away. Space plays/pauses, Esc goes back to the version.
 */
export function SourcePreview({ w, h, top }: { w: number; h: number; top: number }) {
  const { ui, setUi, state, version } = useApp();
  const p = ui.preview!;
  const asset = state?.project.assets.find((a) => a.id === p.assetId);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(p.from);
  const close = () => {
    sourceClock.set("", -1);
    setUi({ preview: undefined });
  };

  // Each click in the text starts again from its word; a take stops at its end.
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let raf = 0;
    const tick = () => {
      setT(v.currentTime);
      sourceClock.set(p.assetId, v.currentTime);
      if (p.to !== undefined && v.currentTime >= p.to) v.pause();
      if (!v.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      tick();
    };
    const onPause = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      tick();
    };
    const start = () => {
      v.currentTime = p.from;
      v.play().catch(() => {});
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("seeked", tick);
    if (v.readyState >= 1) start();
    else v.addEventListener("loadedmetadata", start, { once: true });
    return () => {
      cancelAnimationFrame(raf);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("seeked", tick);
      v.removeEventListener("loadedmetadata", start);
    };
  }, [p.assetId, p.from, p.to, p.n]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select") || e.metaKey || e.ctrlKey) return;
      const v = video.current;
      if (e.key === "Escape") close();
      else if (e.key === " " && v) {
        e.preventDefault();
        if (v.paused) v.play().catch(() => {});
        else v.pause();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!asset) return null;
  const toggle = () => {
    const v = video.current;
    if (v) v.paused ? v.play().catch(() => {}) : v.pause();
  };
  return (
    <div className="stage src-stage" style={{ paddingTop: top }}>
      <div className="fw">
        <div className="fl" style={{ maxWidth: Math.max(w, 260) }}>
          <b>Rush</b>
          <span className="ell">
            {asset.name} · {fmtTime(Math.round(t * 30), 30)}
          </span>
          <button className="btn ghost src-back" onClick={close} title="Revenir à la version (Échap)">
            <X size={12} />
            {version ? `V${version.n}` : "Fermer"}
          </button>
        </div>
        <div className="fr src-frame" style={{ width: w, height: h }} onClick={toggle}>
          <video ref={video} src={assetMedia(asset)} playsInline preload="auto" />
          <span className="src-play">{playing ? <Pause size={14} /> : <Play size={14} />}</span>
        </div>
      </div>
    </div>
  );
}
