import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ForwardRefExoticComponent,
  type RefAttributes,
} from "react";
import {
  Compartment,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { minimalSetup } from "codemirror";
import { historyKeymap, indentWithTab, isolateHistory, redo, undo } from "@codemirror/commands";
import { editorTheme, loadEditorLanguage } from "./DocumentCodeEditor";
import { documentSyntaxHighlight } from "../documents/syntaxHighlight";
import { useResolvedTheme } from "../theme/themeStore";
import {
  parseConflictDocument,
  resolveConflictBlock,
  summarizeConflictDocument,
  type ConflictBlockAction,
  type ConflictDocumentBlock,
  type ConflictSummary,
} from "../utils/conflictDocument";

export interface ConflictInlineEditorHandle {
  focus(): void;
  goToBlock(index: number): void;
  nextBlock(direction: 1 | -1): void;
  replaceDocument(text: string): void;
  undo(): void;
  redo(): void;
}

export interface ConflictCompareRequest {
  index: number;
  ours: string;
  theirs: string;
  base: string | null;
}

export interface ConflictInlineEditorProps {
  initialText: string;
  path: string;
  wrap: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  onChange?: (text: string) => void;
  onSummary?: (summary: ConflictSummary) => void;
  onRequestCompare?: (block: ConflictCompareRequest) => void;
}

type ParsedDocument = ReturnType<typeof parseConflictDocument>;
type ConflictMarkerKind = "open" | "base" | "separator" | "close";
const MARKER_KINDS: readonly ConflictMarkerKind[] = ["open", "base", "separator", "close"];

interface ConflictLensActions {
  resolve(index: number, action: ConflictBlockAction): void;
  compare(index: number): void;
}

const setConflictDecorations = StateEffect.define<DecorationSet>();
const conflictDecorationsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setConflictDecorations)) next = effect.value;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const conflictEditorTheme = EditorView.theme(
  {
    ".cm-conflict-lens": {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "2px 6px",
      padding: "0 14px",
      color: "var(--color-vsc-fg-muted)",
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: "11px",
      lineHeight: "18px",
      userSelect: "none",
    },
    ".cm-conflict-lens-action": {
      appearance: "none",
      border: "0",
      margin: "0",
      padding: "0",
      background: "transparent",
      color: "var(--color-vsc-fg-muted)",
      font: "inherit",
      lineHeight: "18px",
      textAlign: "left",
      whiteSpace: "nowrap",
      cursor: "pointer",
    },
    ".cm-conflict-lens-action:hover": {
      color: "var(--color-vsc-fg-bright)",
      textDecoration: "underline",
    },
    ".cm-conflict-lens-action:focus-visible": {
      color: "var(--color-vsc-fg-bright)",
      outline: "1px solid var(--color-vsc-focus)",
      outlineOffset: "2px",
      borderRadius: "2px",
    },
    ".cm-conflict-lens-action:disabled": {
      color: "var(--color-vsc-fg-dim)",
      cursor: "default",
      textDecoration: "none",
    },
    ".cm-conflict-lens-separator": {
      color: "var(--color-vsc-fg-dim)",
      pointerEvents: "none",
      userSelect: "none",
    },
    ".cm-conflict-marker-line": {
      backgroundColor: "color-mix(in srgb, var(--color-vsc-fg-bright) 4%, transparent)",
    },
    ".cm-conflict-ours-line": {
      backgroundColor: "color-mix(in srgb, var(--color-vsc-info) 7%, transparent)",
    },
    ".cm-conflict-theirs-line": {
      backgroundColor: "color-mix(in srgb, var(--color-vsc-chart-4) 7%, transparent)",
    },
    ".cm-conflict-base-line": {
      backgroundColor: "color-mix(in srgb, var(--color-vsc-fg-muted) 6%, transparent)",
    },
    ".cm-conflict-changed-ours": {
      backgroundColor: "color-mix(in srgb, var(--color-vsc-info) 18%, transparent)",
    },
    ".cm-conflict-changed-theirs": {
      backgroundColor: "color-mix(in srgb, var(--color-vsc-chart-4) 18%, transparent)",
    },
    ".cm-conflict-marker-open .cm-conflict-marker-text": { color: "var(--color-vsc-info)" },
    ".cm-conflict-marker-base .cm-conflict-marker-text": { color: "var(--color-vsc-fg-muted)" },
    ".cm-conflict-marker-separator .cm-conflict-marker-text": { color: "var(--color-vsc-chart-4)" },
    ".cm-conflict-marker-close .cm-conflict-marker-text": { color: "var(--color-vsc-accent-fg)" },
  },
);

class ConflictLensWidget extends WidgetType {
  constructor(
    readonly blockIndex: number,
    readonly readOnly: boolean,
    readonly actions: ConflictLensActions,
  ) {
    super();
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof ConflictLensWidget &&
      other.blockIndex === this.blockIndex &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(): HTMLElement {
    const container = document.createElement("div");
    container.className = "cm-conflict-lens";
    container.dataset.conflictLens = String(this.blockIndex);
    const entries = [
      ["ours", "接受当前更改"],
      ["theirs", "接受传入更改"],
      ["both", "接受双方更改"],
      ["compare", "比较更改"],
    ] as const;
    entries.forEach(([action, label], position) => {
      if (position > 0) {
        const separator = document.createElement("span");
        separator.className = "cm-conflict-lens-separator";
        separator.setAttribute("aria-hidden", "true");
        separator.textContent = "|";
        container.append(separator);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-conflict-lens-action";
      button.dataset.conflictAction = action;
      button.textContent = label;
      button.disabled = this.readOnly;
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (this.readOnly) return;
        if (action === "compare") this.actions.compare(this.blockIndex);
        else this.actions.resolve(this.blockIndex, action);
      });
      container.append(button);
    });
    return container;
  }
}

function blockAtHead(blocks: readonly ConflictDocumentBlock[], head: number, docLength: number): number {
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (head >= block.from && (head < block.to || (block.to === docLength && head === block.to))) {
      return i;
    }
  }
  return -1;
}

/** Prefer the block containing the head, otherwise the next block (wrapping to the last). */
function activeIndexAtHead(
  blocks: readonly ConflictDocumentBlock[],
  head: number,
  docLength: number,
): number {
  if (!blocks.length) return -1;
  const inside = blockAtHead(blocks, head, docLength);
  if (inside >= 0) return inside;
  const next = blocks.findIndex((block) => block.to >= head);
  return next >= 0 ? next : blocks.length - 1;
}

/** The block at the top of the viewport, used only when the cursor is outside every block. */
function viewportActiveIndex(view: EditorView, blocks: readonly ConflictDocumentBlock[]): number {
  if (!blocks.length) return -1;
  try {
    const scroll = view.scrollDOM;
    const height = Math.max(0, scroll.getBoundingClientRect().top + 24 - view.documentTop);
    const probe = view.lineBlockAtHeight(Math.max(0, Math.min(height, view.contentHeight - 1)));
    const pos = view.state.doc.lineAt(Math.max(0, Math.min(view.state.doc.length, probe.from))).from;
    return activeIndexAtHead(blocks, pos, view.state.doc.length);
  } catch {
    // Layout data is unavailable (for example before the first measurement); keep the current block.
    return -1;
  }
}

function buildConflictDecorations(
  state: EditorState,
  parsed: ParsedDocument,
  readOnly: boolean,
  actions: ConflictLensActions,
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const doc = state.doc;
  const lineClasses = new Map<number, Set<string>>();

  const addLineClass = (lineNumber: number, ...classes: string[]) => {
    if (!Number.isInteger(lineNumber) || lineNumber < 1 || lineNumber > doc.lines) return;
    let set = lineClasses.get(lineNumber);
    if (!set) {
      set = new Set<string>();
      lineClasses.set(lineNumber, set);
    }
    for (const className of classes) set.add(className);
  };

  const addLineRange = (start: number | null, end: number | null, className: string) => {
    if (start === null || end === null) return;
    for (let line = Math.max(1, start); line <= Math.min(doc.lines, end); line++) {
      addLineClass(line, className);
    }
  };

  for (const block of parsed.blocks) {
    for (const kind of MARKER_KINDS) {
      const span = block.markerSpans[kind];
      if (!span) continue;
      const line = doc.lineAt(Math.max(0, Math.min(doc.length, span.from)));
      addLineClass(line.number, "cm-conflict-marker-line", `cm-conflict-marker-${kind}`);
      // Keep the raw marker text in the document and only color it.
      if (line.to > line.from) {
        ranges.push(Decoration.mark({ class: "cm-conflict-marker-text" }).range(line.from, line.to));
      }
    }

    addLineRange(block.oursStartLine, block.oursEndLine, "cm-conflict-ours-line");
    addLineRange(block.theirsStartLine, block.theirsEndLine, "cm-conflict-theirs-line");
    addLineRange(block.baseStartLine, block.baseEndLine, "cm-conflict-base-line");
    for (const line of block.changed.ours) addLineClass(line, "cm-conflict-changed-ours");
    for (const line of block.changed.theirs) addLineClass(line, "cm-conflict-changed-theirs");

    ranges.push(
      Decoration.widget({
        widget: new ConflictLensWidget(block.index, readOnly, actions),
        block: true,
        side: -1,
      }).range(block.from),
    );
  }

  for (const [lineNumber, classes] of lineClasses) {
    ranges.push(
      Decoration.line({ class: [...classes].join(" ") }).range(doc.line(lineNumber).from),
    );
  }

  return Decoration.set(ranges, true);
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export const ConflictInlineEditor: ForwardRefExoticComponent<
  ConflictInlineEditorProps & RefAttributes<ConflictInlineEditorHandle>
> = forwardRef<ConflictInlineEditorHandle, ConflictInlineEditorProps>(
  function ConflictInlineEditor(
    {
      initialText,
      path,
      wrap,
      readOnly = false,
      autoFocus = false,
      onChange,
      onSummary,
      onRequestCompare,
    },
    ref,
  ) {
    const resolvedTheme = useResolvedTheme();
    const host = useRef<HTMLDivElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const parsedRef = useRef<ParsedDocument | null>(null);
    const activeIndexRef = useRef(-1);
    const summaryKeyRef = useRef<string | null>(null);
    const latest = useRef({ onChange, onSummary, onRequestCompare, readOnly });
    latest.current = { onChange, onSummary, onRequestCompare, readOnly };

    const wrapping = useRef(new Compartment()).current;
    const language = useRef(new Compartment()).current;
    const permission = useRef(new Compartment()).current;
    const themeScheme = useRef(new Compartment()).current;
    const scheduleDecorationsRef = useRef<(() => void) | null>(null);

    const publishSummary = (parsed: ParsedDocument, activeIndex: number) => {
      activeIndexRef.current = activeIndex;
      rootRef.current?.setAttribute("data-conflict-active", String(activeIndex));
      const nextSummary: ConflictSummary = {
        ...summarizeConflictDocument(parsed, activeIndex),
        activeIndex,
      };
      const key = JSON.stringify(nextSummary);
      if (summaryKeyRef.current === key) return;
      summaryKeyRef.current = key;
      latest.current.onSummary?.(nextSummary);
    };

    const selectBlockStart = (index: number) => {
      const view = viewRef.current;
      const block = parsedRef.current?.blocks[index];
      if (!view || !block) return;
      const position = Math.min(block.from, view.state.doc.length);
      view.dispatch({
        selection: { anchor: position },
        effects: EditorView.scrollIntoView(position, { y: "center" }),
        userEvent: "select",
      });
    };

    const goToBlockInternal = (index: number) => {
      const view = viewRef.current;
      const blocks = parsedRef.current?.blocks;
      if (!view || !blocks?.length || !Number.isFinite(index)) return;
      const target = Math.max(0, Math.min(blocks.length - 1, Math.trunc(index)));
      selectBlockStart(target);
      view.focus();
    };

    const nextBlockInternal = (direction: 1 | -1) => {
      const blocks = parsedRef.current?.blocks;
      if (!blocks?.length) return;
      const current = activeIndexRef.current;
      const next =
        current < 0 || current >= blocks.length
          ? direction === 1
            ? 0
            : blocks.length - 1
          : (current + direction + blocks.length) % blocks.length;
      goToBlockInternal(next);
    };

    const replaceDocumentInternal = (text: string) => {
      const view = viewRef.current;
      if (!view) return;
      const normalized = normalizeNewlines(text);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: normalized },
        selection: { anchor: 0 },
        annotations: isolateHistory.of("full"),
      });
      view.scrollDOM.scrollTop = 0;
    };

    const resolveBlockByIndex = (index: number, action: ConflictBlockAction) => {
      const view = viewRef.current;
      const parsed = parsedRef.current;
      if (!view || !parsed || latest.current.readOnly) return;
      const block = parsed.blocks[index];
      if (!block) return;

      const text = view.state.doc.toString();
      const resolved = resolveConflictBlock(text, block, action);
      // resolveConflictBlock returns the complete document. Apply only the
      // affected block range so native history and the rest of the doc stay local.
      const suffixLength = text.length - block.to;
      const insert = resolved.slice(block.from, resolved.length - suffixLength);

      const nextParsed = parseConflictDocument(resolved);
      const nextBlock =
        nextParsed.blocks.find((candidate) => candidate.from >= block.from) ?? nextParsed.blocks[0];
      const anchor = nextBlock ? nextBlock.from : Math.min(block.from, resolved.length);

      view.dispatch({
        changes: { from: block.from, to: block.to, insert },
        selection: { anchor },
        effects: nextBlock ? [EditorView.scrollIntoView(nextBlock.from, { y: "center" })] : [],
        annotations: isolateHistory.of("full"),
      });
      view.focus();
    };

    const requestCompareByIndex = (index: number) => {
      const block = parsedRef.current?.blocks[index];
      if (!block || latest.current.readOnly) return;
      latest.current.onRequestCompare?.({
        index: block.index,
        ours: block.ours,
        theirs: block.theirs,
        base: block.base ?? null,
      });
    };

    useImperativeHandle(
      ref,
      () => ({
        focus() {
          viewRef.current?.focus();
        },
        goToBlock(index) {
          goToBlockInternal(index);
        },
        nextBlock(direction) {
          nextBlockInternal(direction);
        },
        replaceDocument(text) {
          replaceDocumentInternal(text);
        },
        undo() {
          const view = viewRef.current;
          if (view) undo(view);
        },
        redo() {
          const view = viewRef.current;
          if (view) redo(view);
        },
      }),
      [],
    );

    useLayoutEffect(() => {
      if (!host.current) return;
      const initial = normalizeNewlines(initialText);
      const initialParsed = parseConflictDocument(initial);
      parsedRef.current = initialParsed;
      activeIndexRef.current = -1;
      summaryKeyRef.current = null;

      let disposed = false;
      let scrollFrame = 0;
      let autoFocusFrame = 0;
      let decorationScheduled = false;
      let editorRef: EditorView | null = null;
      const lensActions: ConflictLensActions = {
        resolve: resolveBlockByIndex,
        compare: requestCompareByIndex,
      };

      const scheduleDecorations = () => {
        const current = editorRef;
        if (disposed || decorationScheduled || !current || viewRef.current !== current) return;
        decorationScheduled = true;
        queueMicrotask(() => {
          decorationScheduled = false;
          if (disposed || viewRef.current !== current) return;
          const parsed = parsedRef.current;
          if (!parsed) return;
          current.dispatch({
            effects: setConflictDecorations.of(
              buildConflictDecorations(current.state, parsed, latest.current.readOnly, lensActions),
            ),
          });
        });
      };
      scheduleDecorationsRef.current = scheduleDecorations;

      const extensions = [
        minimalSetup,
        lineNumbers(),
        EditorState.tabSize.of(4),
        editorTheme,
        conflictEditorTheme,
        themeScheme.of(EditorView.darkTheme.of(resolvedTheme === "dark")),
        documentSyntaxHighlight(path),
        conflictDecorationsField,
        Prec.highest(
          keymap.of([
            {
              key: "F7",
              run: () => {
                nextBlockInternal(1);
                return true;
              },
              preventDefault: true,
            },
            {
              key: "Shift-F7",
              run: () => {
                nextBlockInternal(-1);
                return true;
              },
              preventDefault: true,
            },
          ]),
        ),
        keymap.of([
          { key: "Mod-Shift-z", run: redo, preventDefault: true },
          ...historyKeymap,
          indentWithTab,
        ]),
        wrapping.of(wrap ? EditorView.lineWrapping : []),
        language.of([]),
        permission.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        EditorView.contentAttributes.of({
          "aria-label": "冲突文件编辑器",
          spellcheck: "false",
          autocapitalize: "off",
          autocorrect: "off",
        }),
        EditorView.updateListener.of((update) => {
          let parsed = parsedRef.current;
          if (update.docChanged) {
            const text = update.state.doc.toString();
            parsed = parseConflictDocument(text);
            parsedRef.current = parsed;
            latest.current.onChange?.(text);
          }
          if (!update.docChanged && !update.selectionSet) return;
          if (!parsed) return;

          const active = activeIndexAtHead(
            parsed.blocks,
            update.state.selection.main.head,
            update.state.doc.length,
          );
          activeIndexRef.current = active;
          publishSummary(parsed, active);
          if (update.docChanged) scheduleDecorations();
        }),
      ];

      const editor = new EditorView({
        parent: host.current,
        state: EditorState.create({ doc: initial, extensions }),
      });
      editorRef = editor;
      viewRef.current = editor;

      const initialActive = initialParsed.blocks.length ? 0 : -1;
      activeIndexRef.current = initialActive;
      publishSummary(initialParsed, initialActive);
      if (initialParsed.blocks.length) {
        const firstBlock = initialParsed.blocks[0];
        editor.dispatch({
          selection: { anchor: firstBlock.from },
          effects: EditorView.scrollIntoView(firstBlock.from, { y: "center" }),
          userEvent: "select",
        });
      }
      scheduleDecorations();

      const onScroll = () => {
        if (scrollFrame) return;
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0;
          if (disposed || viewRef.current !== editor) return;
          const parsed = parsedRef.current;
          if (!parsed?.blocks.length) return;
          const head = editor.state.selection.main.head;
          if (blockAtHead(parsed.blocks, head, editor.state.doc.length) >= 0) return;
          const next = viewportActiveIndex(editor, parsed.blocks);
          if (next < 0 || next === activeIndexRef.current) return;
          activeIndexRef.current = next;
          publishSummary(parsed, next);
        });
      };
      editor.scrollDOM.addEventListener("scroll", onScroll, { passive: true });

      if (autoFocus) {
        autoFocusFrame = requestAnimationFrame(() => {
          autoFocusFrame = 0;
          if (!disposed && viewRef.current === editor) editor.focus();
        });
      }

      return () => {
        disposed = true;
        if (scheduleDecorationsRef.current === scheduleDecorations) {
          scheduleDecorationsRef.current = null;
        }
        if (scrollFrame) cancelAnimationFrame(scrollFrame);
        if (autoFocusFrame) cancelAnimationFrame(autoFocusFrame);
        editor.scrollDOM.removeEventListener("scroll", onScroll);
        if (viewRef.current === editor) viewRef.current = null;
        parsedRef.current = null;
        activeIndexRef.current = -1;
        summaryKeyRef.current = null;
        editor.destroy();
      };
      // One editor instance per mounted file. The parent remounts this component per file;
      // wrapping, permissions and the language are reconfigured in place below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Toggle CodeMirror's dark/light base theme in place so the editor keeps
    // its document, undo history and selection while the app theme changes.
    useLayoutEffect(() => {
      const editor = viewRef.current;
      if (!editor) return;
      const dark = resolvedTheme === "dark";
      if (editor.state.facet(EditorView.darkTheme) === dark) return;
      editor.dispatch({ effects: themeScheme.reconfigure(EditorView.darkTheme.of(dark)) });
    }, [resolvedTheme, themeScheme]);

    useLayoutEffect(() => {
      viewRef.current?.dispatch({
        effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []),
      });
    }, [wrap, wrapping]);

    useLayoutEffect(() => {
      viewRef.current?.dispatch({
        effects: permission.reconfigure([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
      });
      scheduleDecorationsRef.current?.();
    }, [readOnly, permission]);

    useEffect(() => {
      const editor = viewRef.current;
      if (!editor) return;
      let active = true;
      editor.dispatch({ effects: language.reconfigure([]) });
      void loadEditorLanguage(path)
        .then((extension) => {
          if (!active || viewRef.current !== editor) return;
          editor.dispatch({ effects: language.reconfigure(extension) });
        })
        .catch(() => {
          // Plain text remains fully editable when a language chunk cannot be loaded.
        });
      return () => {
        active = false;
      };
    }, [path, language]);

    return (
      <div
        ref={rootRef}
        data-conflict-root=""
        data-conflict-active="-1"
        className="flex h-full min-h-0 min-w-0 flex-col bg-vsc-editor"
      >
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <div ref={host} data-conflict-editor="" className="h-full w-full min-w-0" />
        </div>
      </div>
    );
  },
);
