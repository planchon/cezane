import type { CaptionsClip, Clip, GraphicClip, MediaClip, Montage } from "@cezane/core";
import { catalog, isGraphic, takesFont } from "@cezane/remotion/src/catalog";
import { fontSample, fontWeights } from "@cezane/remotion/src/fonts";
import { FONT_GROUPS, type FontGroup, TYPEFACES, typeface } from "@cezane/remotion/src/typefaces";
import { ChevronDown, RotateCcw } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { preview, revert, save, SETTINGS } from "../montage/live";
import { usePopover } from "../ui/Pickers";

/**
 * The Properties panel's editors (D62): what Claude sets on a clip, the user sets here too. Each
 * change moves the player at once and is saved as one revision signed by the user (⌘Z undoes it);
 * Claude sees it in its next `overview`. Graphic props come from the component's schema, so a new
 * component gets its editor without code here.
 *
 * The panel shows the saved montage: a control keeps its own value while it is used (a slider
 * moving, a field being typed in, a font hovered) and compares with the saved one to know whether
 * to save. Only the player shows the unsaved changes (montage/live.ts).
 */

// ───────── what a value is set with ─────────

type Set = (v: unknown) => Record<string, unknown>;
/** A control's ways out: show on the player only, save, or drop what was only shown. */
type Out = { live: (v: unknown) => void; save: (v: unknown) => void; revert: () => void };
const out = (target: string, set: Set): Out => ({ live: (v) => preview(target, set(v)), save: (v) => void save(target, set(v)), revert: () => revert(target) });

// ───────── the reel ─────────

/** Settings of the whole reel: its title font. */
export function ReelProps({ montage }: { montage: Montage }) {
  const settings = montage.settings;
  return (
    <div className="sec">
      <div className="sh">Reel</div>
      <Row label="Police des titres">
        <FontPicker value={settings.font} fallback="Celle de chaque titre" io={out(SETTINGS, (v) => ({ font: v }))} />
      </Row>
    </div>
  );
}

// ───────── a clip ─────────

export function ClipProps({ clip: c, montage }: { clip: Clip; montage: Montage }) {
  if (c.type === "graphic") return <GraphicProps c={c} montage={montage} />;
  if (c.type === "captions") return <CaptionsProps c={c} />;
  return <MediaProps c={c} />;
}

type Kind = "text" | "textarea" | "font" | "weight" | "color" | "slider" | "number" | "enum" | "bool" | "skip";
type Spec = { label: string; kind?: Kind; group?: "content" | "style" | "layout"; min?: number; max?: number; step?: number; unit?: "%" | "px" };

/** Labels and controls of the props components share; anything else gets a control from its type. */
const KNOWN: Record<string, Spec> = {
  text: { label: "Texte", kind: "textarea", group: "content" },
  muted: { label: "Suite", kind: "textarea", group: "content" },
  kicker: { label: "Étiquette", group: "content" },
  subtitle: { label: "Sous-titre", group: "content" },
  highlight: { label: "Surligné", group: "content" },
  label: { label: "Légende", group: "content" },
  caption: { label: "Titre", kind: "textarea", group: "content" },
  prefix: { label: "Préfixe", group: "content" },
  suffix: { label: "Suffixe", group: "content" },
  from: { label: "De", group: "content" },
  to: { label: "À", group: "content" },
  decimals: { label: "Décimales", group: "content" },
  emoji: { label: "Emoji", group: "content" },
  url: { label: "Adresse", group: "content" },
  font: { label: "Police", kind: "font", group: "style" },
  weight: { label: "Graisse", kind: "weight", group: "style" },
  size: { label: "Taille", kind: "slider", min: 20, max: 800, step: 1, unit: "px", group: "style" },
  color: { label: "Couleur", kind: "color", group: "style" },
  accent: { label: "Accent", kind: "color", group: "style" },
  captionColor: { label: "Couleur", kind: "color", group: "style" },
  tint: { label: "Teinte", kind: "color", group: "style" },
  style: { label: "Style", group: "style" },
  scrim: { label: "Voile sombre", group: "style" },
  position: { label: "Position", group: "layout" },
  y: { label: "Hauteur", kind: "slider", min: 0, max: 1, step: 0.005, unit: "%", group: "layout" },
  x: { label: "Gauche", kind: "slider", min: 0, max: 1, step: 0.005, unit: "%", group: "layout" },
  align: { label: "Alignement", group: "layout" },
  captionPosition: { label: "Titre", group: "layout" },
  assetId: { label: "", kind: "skip" },
};

const ENUM_LABELS: Record<string, string> = {
  top: "Haut",
  center: "Centre",
  bottom: "Bas",
  left: "Gauche",
  right: "Droite",
  up: "Haut",
  down: "Bas",
  plain: "Simple",
  native: "TikTok",
  ink: "Encre",
  clean: "Clean",
  pill: "Pastille",
  box: "Boîte",
  caps: "Majuscules",
  cover: "Remplir",
  contain: "Contenir",
  iphone: "iPhone",
  browser: "Navigateur",
  none: "Aucun",
};

/** A zod field without its wrappers: its type, choices and default. */
function fieldOf(schema: unknown): { type: string; options?: string[]; def?: unknown } {
  let s = schema as { _zod: { def: Record<string, unknown> & { type: string } } };
  let def: unknown;
  for (;;) {
    const d = s._zod.def;
    if (d.type === "optional" || d.type === "nullable") s = d.innerType as typeof s;
    else if (d.type === "default") {
      def = d.defaultValue;
      s = d.innerType as typeof s;
    } else if (d.type === "pipe") s = d.out as typeof s;
    else break;
  }
  const d = s._zod.def;
  return { type: d.type, options: d.entries ? Object.values(d.entries as Record<string, string>) : undefined, def };
}

/** Text components fall back to their own font: the serif, Inter Tight for numbers. */
const ownFont = (component: string) => (component === "Counter" ? "inter-tight" : "newsreader");

function GraphicProps({ c, montage }: { c: GraphicClip; montage: Montage }) {
  if (!isGraphic(c.component)) return <Section title="Réglages">Composant inconnu : {c.component}</Section>;
  const shape = catalog[c.component].schema.shape as Record<string, unknown>;
  const reelFont = takesFont(c.component) ? montage.settings.font : undefined;
  const font = typeof c.props.font === "string" ? c.props.font : undefined;
  const fontName = (id: string | undefined) => typeface(id)?.name ?? id;
  const effectiveFont = font ?? reelFont ?? ownFont(c.component);
  const prop = (k: string) => out(c.id, (v) => ({ props: { [k]: v } }));
  const rows: Record<"content" | "style" | "layout" | "other", ReactNode[]> = { content: [], style: [], layout: [], other: [] };
  for (const [k, schema] of Object.entries(shape)) {
    const f = fieldOf(schema);
    const spec = KNOWN[k] ?? { label: k };
    const kind: Kind = spec.kind ?? (f.options ? "enum" : f.type === "boolean" ? "bool" : f.type === "number" ? "number" : f.type === "string" ? "text" : "skip");
    if (kind === "skip") continue;
    const value = c.props[k] ?? f.def;
    const set = c.props[k] !== undefined;
    const io = prop(k);
    let ctl: ReactNode;
    if (kind === "font") ctl = <FontPicker value={font} fallback={reelFont ? `Police du reel (${fontName(reelFont)})` : `Par défaut (${fontName(ownFont(c.component))})`} io={io} />;
    else if (kind === "weight") ctl = <WeightPicker font={effectiveFont} value={value as number | undefined} io={io} />;
    else if (kind === "color") ctl = <ColorField value={value as string | undefined} io={io} />;
    else if (kind === "slider") ctl = <Slider value={value as number | undefined} spec={spec} io={io} auto={f.def === undefined} />;
    else if (kind === "enum") ctl = <Choice options={f.options!} value={value as string} io={io} />;
    else if (kind === "bool") ctl = <Switch value={Boolean(value)} io={io} />;
    else if (kind === "number") ctl = <NumberField value={value as number | undefined} io={io} />;
    else ctl = <TextField value={(value as string | undefined) ?? ""} multiline={kind === "textarea"} io={io} />;
    // A prop with no default can go back to automatic (fit to the width, placed from the person…).
    const reset = set && f.def === undefined && !["text", "textarea", "font", "weight"].includes(kind) ? () => io.save(null) : undefined;
    rows[spec.group ?? "other"].push(
      <Row key={k} label={spec.label} reset={reset}>
        {ctl}
      </Row>,
    );
  }
  // Behind the person: their cutout is drawn over the text (BigText and Title place themselves from the head).
  if (c.component === "BigText" || c.component === "Title")
    rows.layout.unshift(
      <Row key="behind" label="Derrière moi">
        <Switch value={Boolean(c.behind)} io={out(c.id, (v) => ({ behind: v ? true : null }))} />
      </Row>,
    );
  return (
    <>
      {rows.content.length > 0 && <Section title="Contenu">{rows.content}</Section>}
      {rows.style.length > 0 && <Section title="Apparence">{rows.style}</Section>}
      {rows.layout.length > 0 && <Section title="Position">{rows.layout}</Section>}
      {rows.other.length > 0 && <Section title="Autres">{rows.other}</Section>}
    </>
  );
}

const CAPTION_LABELS: Record<string, string> = { clean: "Clean", native: "TikTok", pill: "Pastille", box: "Boîte", caps: "Majuscules" };

function CaptionsProps({ c }: { c: CaptionsClip }) {
  const field = (k: string) => out(c.id, (v) => ({ [k]: v }));
  return (
    <>
      <Section title="Apparence">
        <Row label="Style">
          <select className="field" value={c.style} onChange={(e) => field("style").save(e.target.value)}>
            {Object.entries(CAPTION_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Police">
          <FontPicker value={c.font} fallback="Celle du style" io={field("font")} />
        </Row>
        {(c.style === "pill" || c.style === "box" || c.style === "caps") && (
          <Row label="Couleur" reset={c.color ? () => field("color").save(null) : undefined}>
            <ColorField value={c.color} io={field("color")} />
          </Row>
        )}
      </Section>
      <Section title="Position">
        <Row label="Position">
          <Choice options={["top", "center", "bottom"]} value={c.position} io={field("position")} />
        </Row>
        <Row label="Hauteur" reset={c.y !== undefined ? () => field("y").save(null) : undefined}>
          <Slider value={c.y} spec={KNOWN.y!} io={field("y")} auto />
        </Row>
      </Section>
    </>
  );
}

function MediaProps({ c }: { c: MediaClip }) {
  const field = (k: string) => out(c.id, (v) => ({ [k]: v }));
  const focus = (axis: "x" | "y") => out(c.id, (v) => ({ focus: { ...c.focus, [axis]: v } }));
  const box = (k: "x" | "y" | "w" | "h") => out(c.id, (v) => ({ box: { ...(c.box ?? { x: 0, y: 0, w: 1, h: 1 }), [k]: v } }));
  const pct = { label: "", min: 0, max: 1, step: 0.005, unit: "%" as const };
  return (
    <>
      <Section title="Image">
        <Row label="Cadrage">
          <Choice options={["cover", "contain"]} value={c.fit} io={field("fit")} />
        </Row>
        {c.fit === "cover" && (
          <>
            <Row label="Centre X">
              <Slider value={c.focus.x} spec={pct} io={focus("x")} />
            </Row>
            <Row label="Centre Y">
              <Slider value={c.focus.y} spec={pct} io={focus("y")} />
            </Row>
          </>
        )}
        <Row label="Détourage">
          <Switch value={c.cutout} io={field("cutout")} />
        </Row>
        <Row label="Opacité">
          <Slider value={c.opacity} spec={pct} io={field("opacity")} />
        </Row>
      </Section>
      {c.box && (
        <Section title="Cadre" action={<button className="btn ghost" onClick={() => field("box").save(null)}>Plein cadre</button>}>
          {(["x", "y", "w", "h"] as const).map((k) => (
            <Row key={k} label={{ x: "Gauche", y: "Haut", w: "Largeur", h: "Hauteur" }[k]}>
              <Slider value={c.box![k]} spec={pct} io={box(k)} />
            </Row>
          ))}
        </Section>
      )}
      <Section title="Son">
        <Row label="Muet">
          <Switch value={c.muted} io={field("muted")} />
        </Row>
        {!c.muted && (
          <Row label="Volume">
            <Slider value={c.volume} spec={{ label: "", min: 0, max: 2, step: 0.01, unit: "%" }} io={field("volume")} />
          </Row>
        )}
        <Row label="Vitesse">
          <NumberField value={c.speed} io={field("speed")} min={0.1} step={0.05} />
        </Row>
      </Section>
    </>
  );
}

// ───────── layout ─────────

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="sec">
      <div className="sh">
        {title}
        {action && <span className="r">{action}</span>}
      </div>
      {children}
    </div>
  );
}

/** One property: its name on the left, its control on the right (Figma's property rows). */
function Row({ label, children, reset }: { label: string; children: ReactNode; reset?: () => void }) {
  return (
    <div className="pp">
      <span className="pp-l">{label}</span>
      <div className="pp-c">
        {children}
        {reset && (
          <button className="ib" title="Revenir à l'automatique" onClick={reset}>
            <RotateCcw size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

// ───────── controls ─────────

function TextField({ value, multiline, io }: { value: string; multiline?: boolean; io: Out }) {
  const [v, setV] = useState(value);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setV(value);
  }, [value]);
  const commit = () => {
    editing.current = false;
    if (v !== value) io.save(v);
    else io.revert();
  };
  const props = {
    className: "field",
    value: v,
    onFocus: () => (editing.current = true),
    onBlur: commit,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setV(e.target.value);
      io.live(e.target.value);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Enter saves; Shift+Enter is a line break (\n splits the lines of a title).
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.currentTarget.blur();
      }
      if (e.key === "Escape") {
        setV(value);
        io.revert();
        editing.current = false;
        e.currentTarget.blur();
      }
      e.stopPropagation(); // keys go to the field, not to the player's shortcuts
    },
  };
  return multiline ? <textarea {...props} rows={Math.min(4, Math.max(1, v.split("\n").length))} /> : <input {...props} />;
}

function NumberField({ value, io, min, step }: { value: number | undefined; io: Out; min?: number; step?: number }) {
  const [v, setV] = useState(value === undefined ? "" : String(value));
  useEffect(() => setV(value === undefined ? "" : String(value)), [value]);
  const commit = () => {
    const n = Number(v.replace(",", "."));
    if (v.trim() === "" || !Number.isFinite(n) || n === value) return setV(value === undefined ? "" : String(value));
    io.save(min !== undefined ? Math.max(min, n) : n);
  };
  return (
    <input
      className="field pp-num"
      inputMode="decimal"
      value={v}
      step={step}
      placeholder="Auto"
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        e.stopPropagation();
      }}
    />
  );
}

/** A slider with its value: the player follows while it moves, one revision when it is released. */
function Slider({ value, spec, io, auto }: { value: number | undefined; spec: Spec; io: Out; auto?: boolean }) {
  const min = spec.min ?? 0;
  const max = spec.max ?? 1;
  const [v, setV] = useState<number | undefined>(value);
  const moving = useRef(false);
  const latest = useRef(value);
  useEffect(() => {
    if (!moving.current) {
      setV(value);
      latest.current = value;
    }
  }, [value]);
  const end = () => {
    if (!moving.current) return;
    moving.current = false;
    if (latest.current !== undefined && latest.current !== value) io.save(latest.current);
    else io.revert();
  };
  const shown = v ?? (min + max) / 2;
  const label = v === undefined ? (auto ? "Auto" : "—") : spec.unit === "%" ? `${Math.round(v * 100)} %` : `${Math.round(v)}`;
  return (
    <div className="pp-slider">
      <input
        type="range"
        className="zoom pp-range"
        min={min}
        max={max}
        step={spec.step ?? 0.01}
        value={shown}
        style={{ ["--fill" as string]: `${((shown - min) / (max - min)) * 100}%`, opacity: v === undefined ? 0.5 : 1 }}
        onPointerDown={() => (moving.current = true)}
        onKeyDown={(e) => {
          moving.current = true;
          e.stopPropagation();
        }}
        onChange={(e) => {
          const n = Number(e.target.value);
          moving.current = true;
          latest.current = n;
          setV(n);
          io.live(n);
        }}
        onPointerUp={end}
        onKeyUp={end}
        onBlur={end}
      />
      <span className="pp-val">{label}</span>
    </div>
  );
}

function Choice({ options, value, io }: { options: string[]; value: string | undefined; io: Out }) {
  if (options.length > 4)
    return (
      <select className="field" value={value} onChange={(e) => io.save(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {ENUM_LABELS[o] ?? o}
          </option>
        ))}
      </select>
    );
  return (
    <div className="seg pp-seg">
      {options.map((o) => (
        <button key={o} className={o === value ? "on" : ""} onClick={() => o !== value && io.save(o)}>
          {ENUM_LABELS[o] ?? o}
        </button>
      ))}
    </div>
  );
}

function Switch({ value, io }: { value: boolean; io: Out }) {
  return (
    <button className={`sw ${value ? "on" : ""}`} role="switch" aria-checked={value} onClick={() => io.save(!value)}>
      <span />
    </button>
  );
}

/** Colors that work on footage: white, black, the yellow of titles, TikTok's red and pink, iOS blue and green. */
const SWATCHES = ["#FFFFFF", "#111111", "#FFD60A", "#FF3B30", "#FF2D55", "#0A84FF", "#34C759", "#FF9500"];

function ColorField({ value, io }: { value: string | undefined; io: Out }) {
  const [hex, setHex] = useState(value ?? "");
  useEffect(() => setHex(value ?? ""), [value]);
  // The native picker reports every move: shown live, saved once it rests.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pick = (c: string) => {
    setHex(c);
    io.live(c);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => io.save(c), 500);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const same = (c: string) => value?.toLowerCase() === c.toLowerCase();
  return (
    <div className="pp-color">
      {SWATCHES.map((c) => (
        <button key={c} className={`swatch ${same(c) ? "on" : ""}`} style={{ background: c }} title={c} onClick={() => !same(c) && io.save(c)} />
      ))}
      <label className="swatch pick" title="Autre couleur">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#ffffff"} onChange={(e) => pick(e.target.value)} />
      </label>
      <input
        className="field pp-hex"
        value={hex}
        placeholder="—"
        onChange={(e) => setHex(e.target.value)}
        onBlur={() => hex !== (value ?? "") && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) && io.save(hex.toUpperCase())}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          e.stopPropagation();
        }}
      />
    </div>
  );
}

const WEIGHT_NAMES: Record<number, string> = { 100: "Thin", 200: "ExtraLight", 300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black" };

function WeightPicker({ font, value, io }: { font: string; value: number | undefined; io: Out }) {
  const weights = fontWeights(font);
  if (weights.length < 2) return <span className="c2">{weights[0] ? WEIGHT_NAMES[weights[0]] : "—"} (seule graisse)</span>;
  return (
    <select className="field" value={value ?? ""} onChange={(e) => io.save(e.target.value === "" ? null : Number(e.target.value))}>
      <option value="">Auto</option>
      {weights.map((w) => (
        <option key={w} value={w}>
          {w} · {WEIGHT_NAMES[w] ?? w}
        </option>
      ))}
    </select>
  );
}

// ───────── fonts ─────────

let sheets = false;
/** The picker shows each font in itself: their Google stylesheets, added once (fonts download when used). */
function addFontSheets() {
  if (sheets) return;
  sheets = true;
  for (const t of TYPEFACES) {
    const css = fontSample(t.id)?.css;
    if (!css) continue;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = css;
    document.head.appendChild(l);
  }
}

const GROUPS = Object.keys(FONT_GROUPS) as FontGroup[];

/**
 * The fonts of the catalog, each written in itself. Hovering one shows it on the player; a click
 * keeps it; closing the menu without a click puts the previous one back.
 */
function FontPicker({ value, fallback, io }: { value: string | undefined; fallback: string; io: Out }) {
  const { open, setOpen, ref } = usePopover();
  const picked = useRef(false);
  const menu = useRef<HTMLDivElement>(null);
  // The button shows the current font in itself too (a stylesheet only downloads the fonts text uses).
  useEffect(addFontSheets, []);
  useEffect(() => {
    if (!open) return;
    picked.current = false;
    menu.current?.querySelector(".on")?.scrollIntoView({ block: "center" });
    // Closed without a pick: the player goes back to the font the clip has.
    return () => {
      if (!picked.current) io.revert();
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (id: string | null) => {
    picked.current = true;
    setOpen(false);
    if (id !== (value ?? null)) io.save(id);
    else io.revert();
  };
  const t = typeface(value);
  return (
    <div className="fp" ref={ref}>
      <button className="field fp-btn" onClick={() => setOpen(!open)}>
        <span className="ell" style={t ? fontSample(t.id)?.style : undefined}>
          {t?.name ?? fallback}
        </span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="fp-menu scroll" ref={menu} onMouseLeave={io.revert}>
          <button className={`fp-item ${!t ? "on" : ""}`} onMouseEnter={() => io.live(null)} onClick={() => choose(null)}>
            {fallback}
          </button>
          {GROUPS.map((g) => (
            <Fragment key={g}>
              <div className="fp-g">{FONT_GROUPS[g]}</div>
              {TYPEFACES.filter((x) => x.group === g).map((x) => (
                <button key={x.id} className={`fp-item ${x.id === t?.id ? "on" : ""}`} style={fontSample(x.id)?.style} onMouseEnter={() => io.live(x.id)} onClick={() => choose(x.id)}>
                  {x.name}
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
