import type { Asset } from "@cezane/core";
import { FileAudio, Film, Loader2, X } from "lucide-react";
import { type ClipboardEvent, type DragEvent, Fragment, useCallback, useEffect, useRef, useState } from "react";
import { assetThumb, pasteFiles } from "../api";
import { pathForFile } from "../native";
import { useApp } from "../store";

/**
 * What the user pastes (⌘V) or drops into a comment or the Claude tab: images, videos, sounds. They
 * go into Collés/ when the comment or the message is sent, and Claude gets them with it. Links stay
 * in the text: Claude reads what to do with them.
 */
export type Pending = { key: string; file: File; path?: string; preview?: string; kind: "image" | "video" | "audio" };

const kindOf = (f: File): Pending["kind"] | undefined =>
  f.type.startsWith("image/") ? "image" : f.type.startsWith("video/") ? "video" : f.type.startsWith("audio/") ? "audio" : undefined;

let seq = 0;

/** Pasted and dropped files of a composer, until it sends them (`upload` gives their asset ids). */
export function usePasted() {
  const [items, setItems] = useState<Pending[]>([]);
  const live = useRef(items);
  live.current = items;
  // Previews are object URLs: released when they go.
  useEffect(() => () => live.current.forEach((i) => i.preview && URL.revokeObjectURL(i.preview)), []);

  const add = useCallback((files: File[]) => {
    const next = files.flatMap((file): Pending[] => {
      const kind = kindOf(file);
      if (!kind) return [];
      return [{ key: `p${++seq}`, file, path: pathForFile(file), kind, preview: kind === "audio" ? undefined : URL.createObjectURL(file) }];
    });
    if (next.length) setItems((x) => [...x, ...next]);
    return next.length;
  }, []);

  const remove = useCallback((key: string) => {
    setItems((x) => {
      const gone = x.find((i) => i.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return x.filter((i) => i.key !== key);
    });
  }, []);

  const clear = useCallback(() => {
    live.current.forEach((i) => i.preview && URL.revokeObjectURL(i.preview));
    setItems([]);
  }, []);

  return {
    items,
    remove,
    clear,
    /** ⌘V: an image or a file is attached (and not pasted on the canvas too); text (a link) is pasted as usual. */
    onPaste: (e: ClipboardEvent) => {
      if (!e.clipboardData.files.length || !add([...e.clipboardData.files])) return;
      e.preventDefault();
      e.stopPropagation();
    },
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      add([...e.dataTransfer.files]);
    },
    /** Puts what is pending into Collés/ and gives the asset ids (in order). */
    upload: async (): Promise<string[]> => {
      if (!live.current.length) return [];
      const assets = await pasteFiles(live.current);
      return assets.map((a) => a.id);
    },
  };
}

/** The files of a composer not sent yet, each with a cross to take it out. */
export function PendingStrip({ items, onRemove }: { items: Pending[]; onRemove: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="att-strip">
      {items.map((i) => (
        <div key={i.key} className="att" title={i.file.name}>
          {i.kind === "image" ? <img src={i.preview} alt="" /> : i.kind === "video" ? <video src={i.preview} muted preload="metadata" /> : <FileAudio size={16} />}
          <button className="att-x" onClick={() => onRemove(i.key)} title="Retirer">
            <X size={10} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** What a comment carries (assets in Collés/). A click shows the file in Médias. */
export function AttachmentStrip({ ids, onRemove }: { ids: string[]; onRemove?: (id: string) => void }) {
  const { state, setUi } = useApp();
  const assets = ids.map((id) => state?.project.assets.find((a) => a.id === id)).filter((a): a is Asset => Boolean(a));
  if (!assets.length) return null;
  return (
    <div className="att-strip">
      {assets.map((a) => {
        const src = assetThumb(a);
        return (
          <div key={a.id} className="att" title={a.name}>
            <button className="att-open" onClick={() => setUi({ view: "medias", reveal: a.id })} title={`${a.name} · voir dans Médias`}>
              {src ? <img src={src} alt="" /> : a.status === "ingesting" ? <Loader2 size={14} className="spin" /> : a.kind === "audio" ? <FileAudio size={16} /> : <Film size={16} />}
            </button>
            {onRemove && (
              <button className="att-x" onClick={() => onRemove(a.id)} title="Retirer">
                <X size={10} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

/** A comment's text with its links clickable (they open in the browser). */
export function Linked({ text }: { text: string }) {
  const parts: (string | { url: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    parts.push(text.slice(last, m.index), { url: m[0] });
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return (
    <>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          <Fragment key={i}>{p}</Fragment>
        ) : (
          <a key={i} className="lnk" href={p.url} target="_blank" rel="noreferrer" title={p.url}>
            {shortUrl(p.url)}
          </a>
        ),
      )}
    </>
  );
}

/** "x.com/raroque/status/1234…" */
export function shortUrl(url: string): string {
  const s = url.replace(/^https?:\/\/(www\.)?/, "");
  return s.length > 42 ? `${s.slice(0, 41)}…` : s;
}
