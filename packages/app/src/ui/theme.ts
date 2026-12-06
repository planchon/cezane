// Light or dark UI. The choice (Système / Clair / Sombre) lives in localStorage; the resolved theme
// is `data-theme` on <html>, which switches the tokens in styles.css (index.html sets it before the
// first paint). In the Electron app, the choice also goes to nativeTheme: the title bar, the traffic
// lights and the window background then match, and the next launch opens in the right colors.
import { useSyncExternalStore } from "react";

export type ThemePref = "system" | "light" | "dark";
export type Theme = "light" | "dark";

const KEY = "cezane.theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark") return v;
  } catch {}
  return "system";
}

let pref = readPref();
let theme: Theme = resolve();

function resolve(): Theme {
  return pref === "system" ? (media.matches ? "dark" : "light") : pref;
}

function apply() {
  theme = resolve();
  document.documentElement.dataset.theme = theme;
  for (const l of listeners) l();
}

export function setThemePref(next: ThemePref) {
  pref = next;
  try {
    if (next === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {}
  window.cezane?.setTheme?.(next);
  apply();
}

/** Applies the saved choice and follows macOS while it is "system". Call once at startup. */
export function initTheme() {
  window.cezane?.setTheme?.(pref);
  media.addEventListener("change", () => pref === "system" && apply());
  apply();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The resolved theme, for code that needs it outside CSS (tldraw). */
export const useTheme = (): Theme => useSyncExternalStore(subscribe, () => theme);
/** The user's choice, for the switch. */
export const useThemePref = (): ThemePref => useSyncExternalStore(subscribe, () => pref);
