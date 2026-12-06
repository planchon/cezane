/** What the Electron preload exposes (electron/preload.ts). Absent in a plain browser. */
type CezaneBridge = {
  pickFolder: () => Promise<string | null>;
  pathForFile?: (file: File) => string;
  /** Older app builds lack it. */
  setTheme?: (pref: "system" | "light" | "dark") => void;
};

declare global {
  interface Window {
    cezane?: CezaneBridge;
  }
}

/** True in the Electron app (native folder picker available). */
export const hasNativePicker = () => typeof window.cezane?.pickFolder === "function";

/** The macOS folder picker; null when cancelled or outside Electron. */
export async function pickFolder(): Promise<string | null> {
  try {
    return (await window.cezane?.pickFolder()) ?? null;
  } catch {
    return null;
  }
}

/** Where a file dropped from the Finder is on disk (in Electron); undefined for a clipboard image or in a browser. */
export function pathForFile(file: File): string | undefined {
  try {
    return window.cezane?.pathForFile?.(file) || undefined;
  } catch {
    return undefined;
  }
}
