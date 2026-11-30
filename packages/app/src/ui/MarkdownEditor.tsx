import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, placeholder as placeholderExt, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { useEffect, useRef } from "react";

/**
 * Markdown shown rendered, edited in place (like Obsidian's live preview): bullets, headings,
 * bold, italic, code and links are drawn as such, and their syntax comes back only where the
 * caret is. The text stays the exact Markdown: nothing is rewritten on save.
 */
export function MarkdownEditor({ value, onChange, onBlur, placeholder, label }: { value: string; onChange: (v: string) => void; onBlur?: () => void; placeholder?: string; label?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  const cb = useRef({ onChange, onBlur });
  cb.current = { onChange, onBlur };

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          markdown({ base: markdownLanguage }), // GFM; Enter continues a list, Backspace removes its marker
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": label ?? "Markdown", spellcheck: "true" }),
          placeholder ? placeholderExt(placeholder) : [],
          livePreview,
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((t) => t.annotation(external))) cb.current.onChange(u.state.doc.toString());
          }),
          EditorView.domEventHandlers({ blur: () => void cb.current.onBlur?.() }),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A new value from outside (Claude's lines merged in): change only what differs, the caret stays.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (cur === value) return;
    let a = 0;
    while (a < cur.length && a < value.length && cur[a] === value[a]) a++;
    let b = 0;
    while (b < cur.length - a && b < value.length - a && cur[cur.length - 1 - b] === value[value.length - 1 - b]) b++;
    v.dispatch({ changes: { from: a, to: cur.length - b, insert: value.slice(a, value.length - b) }, annotations: external.of(true) });
  }, [value]);

  return <div ref={host} className="md-editor" />;
}

/** Marks the changes that come from `value`, so they are not reported back through onChange. */
const external = Annotation.define<boolean>();

class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "md-bullet";
    s.textContent = "•";
    return s;
  }
}
const bullet = Decoration.replace({ widget: new Bullet() });
const hide = Decoration.replace({});
const line = (cls: string) => Decoration.line({ class: cls });
const mark = (cls: string) => Decoration.mark({ class: cls });

/** Draws the Markdown: syntax marks are hidden except on the lines the selection touches. */
const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged) this.decorations = build(u.view);
    }
  },
  { decorations: (p) => p.decorations },
);

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  // Where the syntax shows: the lines holding the selection, while the editor has focus.
  const active = new Set<number>();
  if (view.hasFocus)
    for (const r of state.selection.ranges) for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) active.add(l);
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number);
  const head = state.selection.main.head;

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (n) => {
        const name = n.name;
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          out.push(line(`md-h md-h${heading[1]}`).range(state.doc.lineAt(n.from).from));
          return;
        }
        switch (name) {
          case "HeaderMark": {
            if (isActive(n.from)) return;
            const end = state.doc.sliceString(n.to, n.to + 1) === " " ? n.to + 1 : n.to;
            out.push(hide.range(n.from, end));
            return;
          }
          case "ListMark": {
            const ln = state.doc.lineAt(n.from);
            const ordered = n.node.parent?.parent?.name === "OrderedList";
            out.push(line(ordered ? "md-li md-ol" : "md-li").range(ln.from));
            if (ordered) return;
            // The bullet stays drawn on the caret's line too, unless the caret is inside the marker.
            const end = state.doc.sliceString(n.to, n.to + 1) === " " ? n.to + 1 : n.to;
            if (view.hasFocus && ln.number === state.doc.lineAt(head).number && head >= n.from && head < end) return;
            out.push(bullet.range(n.from, end));
            return;
          }
          case "TaskMarker":
            out.push(mark("md-task").range(n.from, n.to));
            return;
          case "StrongEmphasis":
            out.push(mark("md-strong").range(n.from, n.to));
            return;
          case "Emphasis":
            out.push(mark("md-em").range(n.from, n.to));
            return;
          case "Strikethrough":
            out.push(mark("md-del").range(n.from, n.to));
            return;
          case "InlineCode":
            out.push(mark("md-code").range(n.from, n.to));
            return;
          case "Link":
            out.push(mark("md-link").range(n.from, n.to));
            return;
          case "URL":
            // Only a link's target hides; a bare or <autolink> URL is the text itself.
            if (n.node.parent?.name !== "Link") return;
            if (!isActive(n.from)) out.push(hide.range(n.from, n.to));
            return;
          case "EmphasisMark":
          case "StrikethroughMark":
          case "CodeMark":
          case "LinkMark":
            if (n.node.parent?.name === "FencedCode" || n.node.parent?.name === "Autolink") return;
            if (!isActive(n.from) && n.from < n.to) out.push(hide.range(n.from, n.to));
            return;
          case "QuoteMark":
            out.push(line("md-quote").range(state.doc.lineAt(n.from).from));
            if (!isActive(n.from)) out.push(hide.range(n.from, state.doc.sliceString(n.to, n.to + 1) === " " ? n.to + 1 : n.to));
            return;
          case "HorizontalRule":
            if (!isActive(n.from)) out.push(line("md-hr").range(state.doc.lineAt(n.from).from), hide.range(n.from, n.to));
            return;
          case "FencedCode":
            for (let l = state.doc.lineAt(n.from).number; l <= state.doc.lineAt(n.to).number; l++) out.push(line("md-pre").range(state.doc.line(l).from));
            return;
        }
      },
    });
  }
  return Decoration.set(out, true);
}
