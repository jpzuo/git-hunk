import { Compartment, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { MergeView } from "@codemirror/merge";

export type DiffGeometrySide = "left" | "right";

/** Line range in document coordinates, independent of the current scroll position. */
export interface DiffDocumentRange {
  top: number;
  bottom: number;
}

/** Projection inputs for the current viewport. Scrolling only changes these offsets. */
export interface DiffGeometrySnapshot {
  /** Bumped whenever measured document geometry or the viewport size changes. */
  revision: number;
  /** Screen offset of the left (baseline) document, relative to the editor viewport. */
  leftOffset: number;
  /** Screen offset of the right (editable) document, relative to the editor viewport. */
  rightOffset: number;
  viewportHeight: number;
  /** Horizontal center of the lane between the two panes, relative to the editor host. */
  laneCenter: number;
  scrollTop: number;
}

/**
 * Read-only geometry interface exposed by DocumentCodeEditor for a MergeView diff.
 * Document ranges stay in document coordinates so scrolling can re-project them
 * without touching code positions or re-measuring the editors.
 */
export interface DiffGeometry {
  measureRange(
    side: DiffGeometrySide,
    startLine: number,
    lineCount: number,
  ): DiffDocumentRange | null;
  readSnapshot(): DiffGeometrySnapshot;
  subscribe(listener: () => void): () => void;
}

/**
 * Measure one version of a Git hunk in CodeMirror document coordinates.
 * A zero-line range is an insertion/deletion boundary after `startLine` lines.
 */
function measureLines(view: EditorView, startLine: number, lineCount: number): DiffDocumentRange | null {
  if (!Number.isFinite(startLine) || !Number.isFinite(lineCount) || lineCount < 0) return null;
  const doc = view.state.doc;
  if (lineCount === 0) {
    if (startLine < 0 || startLine > doc.lines) return null;
    if (startLine === 0) {
      const top = view.lineBlockAt(doc.line(1).from).top;
      return { top, bottom: top };
    }
    const line = doc.line(Math.min(doc.lines, startLine));
    const bottom = view.lineBlockAt(line.from).bottom;
    return { top: bottom, bottom };
  }
  if (startLine < 1 || startLine > doc.lines) return null;
  const first = doc.line(startLine);
  const last = doc.line(Math.min(doc.lines, startLine + lineCount - 1));
  return {
    top: view.lineBlockAt(first.from).top,
    bottom: view.lineBlockAt(last.from).bottom,
  };
}

export function createDiffGeometry(merge: MergeView, host: HTMLElement): DiffGeometry & { dispose(): void } {
  let revision = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    if (disposed) return;
    for (const listener of [...listeners]) listener();
  };
  const invalidate = () => {
    if (disposed) return;
    revision += 1;
    notify();
  };
  const readSnapshot = (): DiffGeometrySnapshot => {
    const scroller = merge.dom;
    const scrollerRect = scroller.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    return {
      revision,
      leftOffset: merge.a.documentTop - hostRect.top,
      rightOffset: merge.b.documentTop - hostRect.top,
      viewportHeight: scroller.clientHeight,
      laneCenter: scrollerRect.left - hostRect.left + scroller.clientLeft + scroller.clientWidth / 2,
      scrollTop: scroller.scrollTop,
    };
  };
  const geometryListener = EditorView.updateListener.of(update => {
    if (update.docChanged || update.geometryChanged || update.viewportChanged) invalidate();
  });
  const compartment = new Compartment();
  merge.a.dispatch({ effects: StateEffect.appendConfig.of(compartment.of(geometryListener)) });
  merge.b.dispatch({ effects: StateEffect.appendConfig.of(compartment.of(geometryListener)) });
  // Run through CodeMirror's measurement loop so wrapped lines and MergeView
  // spacers are projected only after the editors finish measuring them.
  const request = { key: {}, read: () => null, write: () => invalidate() };
  const resize = new ResizeObserver(() => {
    if (disposed) return;
    merge.a.requestMeasure(request);
    merge.b.requestMeasure(request);
  });
  resize.observe(merge.dom);
  resize.observe(merge.a.contentDOM);
  resize.observe(merge.b.contentDOM);
  const scroll = () => notify();
  merge.dom.addEventListener("scroll", scroll, { passive: true });
  merge.a.requestMeasure(request);
  merge.b.requestMeasure(request);
  return {
    measureRange: (side, startLine, lineCount) =>
      measureLines(side === "left" ? merge.a : merge.b, startLine, lineCount),
    readSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      merge.dom.removeEventListener("scroll", scroll);
      resize.disconnect();
      try {
        merge.a.dispatch({ effects: compartment.reconfigure([]) });
        merge.b.dispatch({ effects: compartment.reconfigure([]) });
      } catch {
        /* The editors may already be destroyed while unmounting. */
      }
    },
  };
}
