// The fonts offered for titles and captions. No React here: the server (Claude's catalog) and the
// app (the font picker) import it; fonts.ts loads them.
//
// Picked on 2026-11-30 from what TikTok / Reels creators and designers use (Montserrat, Bebas Neue,
// Anton, TikTok Sans in CapCut and caption tools; Bricolage Grotesque, Instrument Serif on the
// design side), plus the Studio look's Newsreader and Inter Tight. All are Google Fonts (OFL, free
// for commercial use) except Newsreader, self-hosted (public/fonts).

export type FontGroup = "condensed" | "creator" | "grotesk" | "serif" | "fun" | "hand" | "mono";

/** Group names in the font picker, in this order. */
export const FONT_GROUPS: Record<FontGroup, string> = {
  condensed: "Titres condensés",
  creator: "Sans des créateurs",
  grotesk: "Grotesk design",
  serif: "Serif éditorial",
  fun: "Fun",
  hand: "Manuscrit",
  mono: "Machine à écrire",
};

export type Typeface = {
  id: string;
  name: string;
  group: FontGroup;
  /** The weight titles use when the clip does not give one. */
  weight: number;
  italic?: boolean;
  /** Average advance of a capital or digit at that weight, in em (measured): BigText fits words to the width with it. */
  advance: number;
  /** What it is for, for Claude. */
  use: string;
};

export const TYPEFACES = [
  { id: "anton", name: "Anton", group: "condensed", weight: 400, advance: 0.43, use: "tall condensed impact; big titles touching the top, behind the person" },
  { id: "bebas", name: "Bebas Neue", group: "condensed", weight: 400, advance: 0.36, use: "condensed caps, the classic title/callout of CapCut templates" },
  { id: "league-gothic", name: "League Gothic", group: "condensed", weight: 400, advance: 0.33, use: "narrowest condensed; huge words that still fit" },
  { id: "oswald", name: "Oswald", group: "condensed", weight: 700, advance: 0.49, use: "condensed grotesk, a little wider and softer than Anton" },
  { id: "antonio", name: "Antonio", group: "condensed", weight: 700, advance: 0.41, use: "condensed, refined; chapter titles" },
  { id: "montserrat", name: "Montserrat", group: "creator", weight: 900, advance: 0.68, use: "the creators' #1 for captions and hooks (Black)" },
  { id: "tiktok-sans", name: "TikTok Sans", group: "creator", weight: 800, advance: 0.63, use: "TikTok's own font: looks typed in the app" },
  { id: "poppins", name: "Poppins", group: "creator", weight: 800, advance: 0.61, use: "round geometric; lifestyle, friendly" },
  { id: "inter", name: "Inter", group: "creator", weight: 900, advance: 0.63, use: "neutral heavy sans; clean hooks" },
  { id: "archivo-black", name: "Archivo Black", group: "creator", weight: 400, advance: 0.7, use: "wide heavy grotesk; punchy one-word titles" },
  { id: "bricolage", name: "Bricolage Grotesque", group: "grotesk", weight: 800, advance: 0.61, use: "the designers' grotesk of 2025–2026, quirky" },
  { id: "syne", name: "Syne", group: "grotesk", weight: 800, advance: 1.06, use: "very wide, arty; one short word" },
  { id: "space-grotesk", name: "Space Grotesk", group: "grotesk", weight: 700, advance: 0.57, use: "techy grotesk; tech and product content" },
  { id: "unbounded", name: "Unbounded", group: "grotesk", weight: 800, advance: 0.8, use: "wide rounded display; Y2K / web3 feel" },
  { id: "instrument-sans", name: "Instrument Sans", group: "grotesk", weight: 700, advance: 0.61, use: "sober modern grotesk, pairs with Instrument Serif" },
  { id: "inter-tight", name: "Inter Tight", group: "grotesk", weight: 700, advance: 0.59, use: "tight grotesk of the Studio look" },
  { id: "instrument-serif", name: "Instrument Serif", group: "serif", weight: 400, advance: 0.43, use: "condensed editorial serif, very trendy on Reels and carousels" },
  { id: "instrument-serif-italic", name: "Instrument Serif italique", group: "serif", weight: 400, italic: true, advance: 0.43, use: "its italic; quotes, aesthetic reels" },
  { id: "dm-serif", name: "DM Serif Display", group: "serif", weight: 400, advance: 0.55, use: "high-contrast display serif; elegant titles" },
  { id: "playfair", name: "Playfair Display", group: "serif", weight: 900, advance: 0.63, use: "fashion/magazine serif (Black)" },
  { id: "gloock", name: "Gloock", group: "serif", weight: 400, advance: 0.6, use: "heavy soft serif; warm, bold titles" },
  { id: "newsreader", name: "Newsreader", group: "serif", weight: 600, advance: 0.64, use: "the Studio look's serif (default of titles and clean captions)" },
  { id: "bangers", name: "Bangers", group: "fun", weight: 400, advance: 0.38, use: "comic-book caps; reactions, gaming" },
  { id: "luckiest-guy", name: "Luckiest Guy", group: "fun", weight: 400, advance: 0.52, use: "fat cartoon caps; MrBeast-style energy" },
  { id: "dela-gothic", name: "Dela Gothic One", group: "fun", weight: 400, advance: 0.82, use: "ultra-heavy wide; loud single words" },
  { id: "caveat", name: "Caveat", group: "hand", weight: 700, advance: 0.47, use: "handwriting; notes, annotations" },
  { id: "permanent-marker", name: "Permanent Marker", group: "hand", weight: 400, advance: 0.61, use: "marker pen; raw, DIY" },
  { id: "courier-prime", name: "Courier Prime", group: "mono", weight: 700, advance: 0.59, use: "typewriter; storytelling, quotes" },
  { id: "space-mono", name: "Space Mono", group: "mono", weight: 700, advance: 0.6, use: "techy mono; code, data" },
] as const satisfies readonly Typeface[];

export type FontId = (typeof TYPEFACES)[number]["id"];

/** The typeface of an id; undefined for no font or an unknown id (the component's own font is used). */
export const typeface = (id: unknown): Typeface | undefined => TYPEFACES.find((t) => t.id === id);

/** One line per font, for Claude. */
export const typefacesDoc = () => TYPEFACES.map((t) => `${t.id} (${t.name}): ${t.use}`).join("; ");
