import { type Asset, BED_DB, type ExportRecord, type Montage, musicMode, type Project } from "./schema";
import { clipEnd, montageDuration } from "./timeline";

const sec = (f: number, fps: number) => `${(f / fps).toFixed(2)}s`;

const PROPS_MAX = 300;
const START_ASSETS = 20;

/** One asset for Claude: id, name, kind, length, size, what is ready. */
export function assetLine(a: Asset): string {
  // While an import runs, say what is there already: the transcript comes before the image.
  const pending =
    a.status === "ingesting"
      ? [a.kind === "video" && !(a.derived.proxy ?? a.derived.normalized) ? "image in progress" : "", a.hasAudio && !a.derived.transcript && a.kind === "video" ? "transcript in progress" : ""].filter(Boolean).join(", ") || "importing"
      : "";
  const meta = [a.kind, a.duration ? `${a.duration.toFixed(1)}s` : "", a.width ? `${a.width}x${a.height}` : "", a.derived.transcript ? "transcript" : "", pending, a.status === "error" ? "error" : "", a.missing ? "FILE MISSING" : ""].filter(Boolean);
  return `- ${a.id} "${a.name}" ${meta.join(" ")} (${a.provenance.type})`;
}

/** Compact text summary of a project for Claude: ids, timings. The comments it handles come in their dossiers. */
export function overview(p: Project, m: Montage, exp: ExportRecord | undefined, revision: number): string {
  const fps = m.settings.fps;
  const lines: string[] = [];
  const dur = montageDuration(m);
  lines.push(`Project "${p.name}" · montage ${m.id} ${m.settings.width}x${m.settings.height}@${fps} · ${dur}f (${sec(dur, fps)}) · rev ${revision}`);
  if (exp) lines.push(`Last export (${exp.status}) of rev ${exp.revision}${exp.revision === revision ? " (up to date)" : ""}. The user watches the montage live: never export unless asked.`);
  const music = musicMode(m.audio);
  const musicInfo = music === "bed" ? `bed ${m.audio.bedDb ?? BED_DB} dB under the voice` : music === "sidechain" ? `sidechain ducking ${m.audio.duckDb} dB` : "untouched";
  lines.push(`Audio: target ${m.audio.targetLufs} LUFS, voice=${m.audio.voice}, music=${musicInfo}`);
  const g = m.settings.grade;
  lines.push(g ? `Grade: ${g.lut} ${Math.round(g.intensity * 100)}%${g.vignette ? `, vignette ${Math.round(g.vignette * 100)}%` : ""}` : "Grade: none");
  lines.push("", "Tracks (bottom→top), frames:");
  for (const t of m.tracks) {
    lines.push(`- ${t.id} ${t.kind}${t.role ? `/${t.role}` : ""} "${t.name}"${t.hidden ? " hidden" : ""}${t.muted ? " muted" : ""}`);
    for (const c of t.clips) {
      const span = `${c.start}-${clipEnd(c)}`;
      if (c.type === "media") {
        const a = p.assets.find((x) => x.id === c.assetId);
        const extra = [
          c.speed !== 1 ? `x${c.speed}` : "",
          c.zoom ? `zoom ${c.zoom.from}→${c.zoom.to}` : "",
          c.cutout ? "cutout" : "",
          c.muted ? "muted" : c.volume !== 1 ? `vol ${c.volume}` : "",
          c.fit === "contain" ? "contain" : "",
        ].filter(Boolean);
        lines.push(`  ${c.id} media ${span} ${a ? `"${a.name}"` : c.assetId} src@${c.srcIn.toFixed(2)}s ${extra.join(" ")}`.trimEnd());
      } else if (c.type === "graphic") {
        // Props in full when short; long ones are cut, and `clips` gives them all (never edit blind).
        const props = JSON.stringify(c.props);
        lines.push(`  ${c.id} ${c.component} ${span} ${props.length > PROPS_MAX ? `${props.slice(0, PROPS_MAX)}… (cut: \`clips\` gives all)` : props}`);
      } else {
        const text = c.words.map((w) => w.text).join(" ");
        lines.push(`  ${c.id} captions/${c.style} ${span} ${c.words.length} words "${text.slice(0, 60)}${text.length > 60 ? "…" : ""}"`);
      }
    }
  }
  // The assets the montage uses; the others are one call away (`assets`). An empty montage lists
  // what there is to start from.
  const json = JSON.stringify(m.tracks);
  const used = p.assets.filter((a) => json.includes(`"${a.id}"`));
  const others = p.assets.filter((a) => !used.includes(a));
  if (used.length) {
    lines.push("", "Assets in the montage:");
    for (const a of used) lines.push(assetLine(a));
  }
  if (!used.length && others.length) {
    lines.push("", "Assets:");
    for (const a of others.slice(0, START_ASSETS)) lines.push(assetLine(a));
    if (others.length > START_ASSETS) lines.push(`- (${others.length - START_ASSETS} more: \`assets\`)`);
  } else if (others.length) lines.push("", `Other assets in the project: ${others.length} (\`assets\` lists them).`);
  return lines.join("\n");
}
