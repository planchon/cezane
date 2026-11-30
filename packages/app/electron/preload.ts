// Preload of the Cezane window (sandboxed, context isolation on): the native capabilities the page
// gets are the macOS folder picker, as window.cezane.pickFolder(), and the path of a file dropped
// from the Finder, as window.cezane.pathForFile(file) (the server links it instead of a copy).
import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("cezane", {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("cezane:pick-folder"),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
});
