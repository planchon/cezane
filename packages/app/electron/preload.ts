// Preload of the Cezane window (sandboxed, context isolation on): the native capabilities the page
// gets are the macOS folder picker, as window.cezane.pickFolder(), and the path of a file dropped
// from the Finder, as window.cezane.pathForFile(file) (the server links it instead of a copy), and the
// Système / Clair / Sombre choice, as window.cezane.setTheme(pref) (see src/ui/theme.ts).
import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("cezane", {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("cezane:pick-folder"),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  setTheme: (pref: "system" | "light" | "dark"): void => ipcRenderer.send("cezane:theme", pref),
});
