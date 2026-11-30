import { post, uploadFiles } from "../api";
import { attempt } from "./toast";

/** Exports the montage into Exports/<reel>.mp4 (over the previous export). */
export const exportReel = () => attempt(() => post("/api/export", {}), "Export lancé");

/** Goes back to the montage as it was before the last Claude session (a new revision). */
export const undoSession = () => attempt(() => post("/api/undo-session", {}), "Session de Claude annulée");

/** Imports files into the project as assets. */
export const importFiles = (files: File[]) => {
  if (files.length) void attempt(() => uploadFiles(files), `${files.length} fichier(s) importé(s)`);
};
