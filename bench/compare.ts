#!/usr/bin/env bun
/**
 * Two benchmark results side by side (median per scenario):
 *   bun bench/compare.ts bench/results/<before>.json bench/results/<after>.json
 */
import { readFileSync } from "node:fs";

type Render = { name: string; seconds: number; previewSeconds?: number; cutoutCold?: boolean; segments?: { rendered: number; total: number } };
type Claude = { sessionSeconds: number; watchableSeconds?: number; versionReadySeconds?: number; claude?: { modelSeconds: number; toolWaitSeconds: number; turns: number; tokens?: Record<string, number> } };
type Result = { label: string; commit: string; import?: { seconds: number; milestones?: Record<string, number> }; renders?: Render[][]; firstCut?: Claude[]; batch?: Claude[] };

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f!, "utf8")) as Result);
if (!a || !b) throw new Error("usage: bun bench/compare.ts <before.json> <after.json>");

const median = (xs: (number | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((p, q) => p - q);
  if (!v.length) return undefined;
  return v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
};
const fmt = (x?: number) => (x === undefined ? "—" : x >= 90 ? `${Math.floor(x / 60)} min ${String(Math.round(x % 60)).padStart(2, "0")} s` : `${Math.round(x * 10) / 10} s`);
const gain = (x?: number, y?: number) => (x === undefined || y === undefined || !x ? "" : y <= x ? `÷${(x / Math.max(y, 0.1)).toFixed(1)}` : `×${(y / x).toFixed(1)}`);
const row = (label: string, x?: number, y?: number) => `| ${label} | ${fmt(x)} | ${fmt(y)} | ${gain(x, y)} |`;

const out = [`# ${a.label} (${a.commit}) → ${b.label} (${b.commit})`, "", "| Étape | Avant | Après | |", "|---|---|---|---|"];
out.push(row("Import du rush, cache vide", a.import?.seconds, b.import?.seconds));
const transcript = (r: Result) => Object.entries(r.import?.milestones ?? {}).find(([k]) => k.includes("dji") && k.endsWith("transcript"))?.[1];
out.push(row("… transcription disponible (Claude peut commencer)", transcript(a), transcript(b)));

// Watching a state of the montage: a rendered version before, the live player ready after.
const steps = (r: Result) => r.renders?.[0]?.map((_, i) => r.renders!.map((rep) => rep[i]!).filter(Boolean)) ?? [];
const sa = steps(a);
const sb = steps(b);
sa.forEach((xs, i) => {
  const ys = sb[i] ?? [];
  const name = xs[0]!.name;
  const warm = (zs: Render[]) => zs.filter((z) => !z.cutoutCold);
  const cold = (zs: Render[]) => zs.find((z) => z.cutoutCold);
  const watchA = (zs: Render[]) => median(zs.map((z) => z.seconds));
  const watchB = (zs: Render[]) => median(zs.map((z) => z.previewSeconds ?? z.seconds));
  out.push(row(`Voir « ${name} »`, watchA(warm(xs).length ? warm(xs) : xs), watchB(warm(ys).length ? warm(ys) : ys)));
  if (cold(xs) || cold(ys)) out.push(row(`… détourage à froid`, cold(xs)?.seconds, cold(ys)?.previewSeconds ?? cold(ys)?.seconds));
  if (ys.some((y) => y.previewSeconds !== undefined)) out.push(row(`… export en pleine résolution`, undefined, median(warm(ys).map((y) => y.seconds))));
});

for (const [key, title] of [["firstCut", "Premier montage"], ["batch", "Lot de commentaires"]] as const) {
  const xs = a[key] ?? [];
  const ys = b[key] ?? [];
  if (!xs.length && !ys.length) continue;
  const w = (zs: Claude[]) => median(zs.map((z) => z.watchableSeconds ?? z.versionReadySeconds));
  out.push(row(`${title} : envoi → montage regardable`, w(xs), w(ys)));
  out.push(row(`… dont session de Claude`, median(xs.map((z) => z.sessionSeconds)), median(ys.map((z) => z.sessionSeconds))));
  out.push(row(`… dont réflexion de Claude`, median(xs.map((z) => z.claude?.modelSeconds)), median(ys.map((z) => z.claude?.modelSeconds))));
  out.push(row(`… dont attente des outils`, median(xs.map((z) => z.claude?.toolWaitSeconds)), median(ys.map((z) => z.claude?.toolWaitSeconds))));
  const after = (zs: Claude[]) => median(zs.map((z) => (z.watchableSeconds ?? z.versionReadySeconds) !== undefined ? (z.watchableSeconds ?? z.versionReadySeconds)! - z.sessionSeconds : undefined));
  out.push(row(`… dont attente après la session (rendu / préparation)`, after(xs), after(ys)));
  const share = (zs: Claude[]) => {
    const t = w(zs);
    const m = median(zs.map((z) => z.claude?.modelSeconds));
    return t && m !== undefined ? Math.round((m / t) * 100) : undefined;
  };
  out.push(`| … part de la réflexion de Claude dans l'attente | ${share(xs) ?? "—"} % | ${share(ys) ?? "—"} % | |`);
  // Every turn re-reads the whole context: what a session costs on the subscription.
  const read = (zs: Claude[]) => median(zs.map((z) => (z.claude?.tokens ? (z.claude.tokens.input_tokens ?? 0) + (z.claude.tokens.cache_creation_input_tokens ?? 0) + (z.claude.tokens.cache_read_input_tokens ?? 0) : undefined)));
  const k = (x?: number) => (x === undefined ? "—" : `${Math.round(x / 1000)} k`);
  const ra = read(xs);
  const rb = read(ys);
  out.push(`| … tokens lus par la session | ${k(ra)} | ${k(rb)} | ${gain(ra, rb)} |`);
  out.push(`| … tours de Claude | ${median(xs.map((z) => z.claude?.turns)) ?? "—"} | ${median(ys.map((z) => z.claude?.turns)) ?? "—"} | |`);
}
console.log(out.join("\n"));
