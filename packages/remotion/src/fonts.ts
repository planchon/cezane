import * as Anton from "@remotion/google-fonts/Anton";
import * as Antonio from "@remotion/google-fonts/Antonio";
import * as ArchivoBlack from "@remotion/google-fonts/ArchivoBlack";
import * as Bangers from "@remotion/google-fonts/Bangers";
import * as BebasNeue from "@remotion/google-fonts/BebasNeue";
import * as BricolageGrotesque from "@remotion/google-fonts/BricolageGrotesque";
import * as Caveat from "@remotion/google-fonts/Caveat";
import * as CourierPrime from "@remotion/google-fonts/CourierPrime";
import * as DelaGothicOne from "@remotion/google-fonts/DelaGothicOne";
import * as DMSerifDisplay from "@remotion/google-fonts/DMSerifDisplay";
import { loadFont as loadGeistMono } from "@remotion/google-fonts/GeistMono";
import * as Gloock from "@remotion/google-fonts/Gloock";
import * as Inter from "@remotion/google-fonts/Inter";
import * as InstrumentSans from "@remotion/google-fonts/InstrumentSans";
import * as InstrumentSerif from "@remotion/google-fonts/InstrumentSerif";
import * as InterTight from "@remotion/google-fonts/InterTight";
import * as LeagueGothic from "@remotion/google-fonts/LeagueGothic";
import * as LuckiestGuy from "@remotion/google-fonts/LuckiestGuy";
import * as Montserrat from "@remotion/google-fonts/Montserrat";
import * as Oswald from "@remotion/google-fonts/Oswald";
import * as PermanentMarker from "@remotion/google-fonts/PermanentMarker";
import * as PlayfairDisplay from "@remotion/google-fonts/PlayfairDisplay";
import * as Poppins from "@remotion/google-fonts/Poppins";
import * as SpaceGrotesk from "@remotion/google-fonts/SpaceGrotesk";
import * as SpaceMono from "@remotion/google-fonts/SpaceMono";
import * as Syne from "@remotion/google-fonts/Syne";
import * as TikTokSans from "@remotion/google-fonts/TikTokSans";
import * as Unbounded from "@remotion/google-fonts/Unbounded";
import { cancelRender, continueRender, delayRender, staticFile } from "remotion";
import { type FontId, typeface } from "./typefaces";

const subsets = ["latin", "latin-ext"] as const;

const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXT =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF";

/**
 * Newsreader, self-hosted as a variable font with its optical sizes (opsz 6–72): the display cut
 * at title sizes, the text cut at caption sizes. OFL, files in public/fonts.
 */
const SERIF = "Newsreader Variable";
if (typeof document !== "undefined" && typeof FontFace !== "undefined") {
  const handle = delayRender("Loading Newsreader");
  const faces = [
    ["normal", "newsreader-latin.woff2", LATIN],
    ["normal", "newsreader-latin-ext.woff2", LATIN_EXT],
    ["italic", "newsreader-italic-latin.woff2", LATIN],
    ["italic", "newsreader-italic-latin-ext.woff2", LATIN_EXT],
  ].map(([style, file, range]) => {
    const f = new FontFace(SERIF, `url(${staticFile(`fonts/${file}`)}) format('woff2')`, { style, weight: "200 800", unicodeRange: range });
    document.fonts.add(f);
    return f.load();
  });
  Promise.all(faces)
    .then(() => continueRender(handle))
    .catch((e) => cancelRender(e));
}

/**
 * The type system: a serif for everything people read (titles, captions), a tight grotesk for
 * UI-like bits (cursor tags), a mono for small labels, and TikTok Sans for text that should look
 * typed in the TikTok app.
 */
export const fonts = {
  serif: SERIF,
  sans: InterTight.loadFont("normal", { weights: ["500", "600", "700"], subsets: [...subsets] }).fontFamily,
  mono: loadGeistMono("normal", { weights: ["400", "500"], subsets: [...subsets] }).fontFamily,
  native: TikTokSans.loadFont("normal", { weights: ["600", "700", "800"], subsets: [...subsets] }).fontFamily,
};

// ───────── the fonts users and Claude pick (typefaces.ts), loaded on first use ─────────

type GoogleFont = {
  fontFamily: string;
  getInfo: () => { fonts: Record<string, Record<string, Record<string, string>>>; subsets: string[] };
  loadFont: (style?: string, options?: { weights?: string[]; subsets?: string[] }) => unknown;
};

// Each module types its own styles and weights; they all share this shape.
const GOOGLE = {
  anton: Anton,
  bebas: BebasNeue,
  "league-gothic": LeagueGothic,
  oswald: Oswald,
  antonio: Antonio,
  montserrat: Montserrat,
  "tiktok-sans": TikTokSans,
  poppins: Poppins,
  inter: Inter,
  "archivo-black": ArchivoBlack,
  bricolage: BricolageGrotesque,
  syne: Syne,
  "space-grotesk": SpaceGrotesk,
  unbounded: Unbounded,
  "instrument-sans": InstrumentSans,
  "inter-tight": InterTight,
  "instrument-serif": InstrumentSerif,
  "instrument-serif-italic": InstrumentSerif,
  "dm-serif": DMSerifDisplay,
  playfair: PlayfairDisplay,
  gloock: Gloock,
  bangers: Bangers,
  "luckiest-guy": LuckiestGuy,
  "dela-gothic": DelaGothicOne,
  caveat: Caveat,
  "permanent-marker": PermanentMarker,
  "courier-prime": CourierPrime,
  "space-mono": SpaceMono,
} as unknown as Record<Exclude<FontId, "newsreader">, GoogleFont>;

const infos = new Map<string, ReturnType<GoogleFont["getInfo"]>>();
const infoOf = (id: string, g: GoogleFont) => {
  if (!infos.has(id)) infos.set(id, g.getInfo());
  return infos.get(id)!;
};

/** The weights a font of the catalog has (Newsreader is variable, 200–800). */
export function fontWeights(id: string): number[] {
  if (id === "newsreader") return [200, 300, 400, 500, 600, 700, 800];
  const g = GOOGLE[id as keyof typeof GOOGLE];
  if (!g) return [];
  const t = typeface(id);
  const styles = infoOf(id, g).fonts;
  return Object.keys(styles[t?.italic ? "italic" : "normal"] ?? styles.normal ?? {})
    .map(Number)
    .sort((a, b) => a - b);
}

/** The weight a font has closest to `wanted` (the heavier one on a tie). */
export function nearestWeight(id: string, wanted: number): number {
  const ws = fontWeights(id);
  if (!ws.length) return wanted;
  return ws.reduce((best, w) => (Math.abs(w - wanted) < Math.abs(best - wanted) || (Math.abs(w - wanted) === Math.abs(best - wanted) && w > best) ? w : best));
}

const requested = new Set<string>();

/**
 * Style of a font of the catalog at a weight (the nearest it has; default: the font's title
 * weight), loading it the first time (the frame waits for it). Undefined when `id` is not a font
 * of the catalog: the component keeps its own font.
 */
export function fontFace(id: unknown, weight?: number, italic?: boolean) {
  const t = typeface(id);
  if (!t) return undefined;
  const it = italic ?? t.italic ?? false;
  if (t.id === "newsreader") return serif(weight ?? t.weight, it);
  const g = GOOGLE[t.id as keyof typeof GOOGLE];
  const w = nearestWeight(t.id, weight ?? t.weight);
  const info = infoOf(t.id, g);
  const style = it && info.fonts.italic ? "italic" : "normal";
  const key = `${t.id}:${style}:${w}`;
  if (!requested.has(key) && typeof document !== "undefined") {
    requested.add(key);
    // Only the subsets the font has: asking for a missing one throws.
    g.loadFont(style, { weights: [String(w)], subsets: subsets.filter((s) => info.subsets.includes(s)) });
  }
  return { fontFamily: g.fontFamily, fontWeight: w, fontStyle: style as "normal" | "italic" };
}

/** Letter spacing per family at display sizes. */
export const tracking = { display: "-0.02em", sans: "-0.045em", text: "-0.01em", mono: "-0.01em" } as const;

/** Style of the serif: optical sizes follow the font size. */
export const serif = (weight: number, italic = false) => ({
  fontFamily: SERIF,
  fontWeight: weight,
  fontStyle: italic ? ("italic" as const) : ("normal" as const),
  fontOpticalSizing: "auto" as const,
});

/**
 * For the app's font picker: the CSS of a font at its title weight and the Google Fonts stylesheet
 * of that cut, loaded by a plain <link> (the player does not wait for it). No stylesheet for
 * Newsreader: this module registers it.
 */
export function fontSample(id: string): { style: { fontFamily: string; fontWeight: number; fontStyle: "normal" | "italic" }; css?: string } | undefined {
  const t = typeface(id);
  if (!t) return undefined;
  if (t.id === "newsreader") return { style: { fontFamily: SERIF, fontWeight: t.weight, fontStyle: "normal" } };
  const g = GOOGLE[t.id as keyof typeof GOOGLE];
  const it = Boolean(t.italic);
  const family = g.fontFamily;
  return {
    style: { fontFamily: family, fontWeight: t.weight, fontStyle: it ? "italic" : "normal" },
    css: `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:ital,wght@${it ? 1 : 0},${t.weight}&display=swap`,
  };
}
