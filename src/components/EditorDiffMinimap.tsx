import { useLayoutEffect, useRef, useState } from "react";
import { Compartment, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { MergeView } from "@codemirror/merge";
import { DiffMinimap, type MinimapLayer, type MinimapViewport } from "./DiffMinimap";
import { diffColors } from "../utils/diffAppearance";

/** MergeView owns one vertical scroller and aligns its two editors with spacers. */
export function EditorDiffMinimap({ merge }: { merge: MergeView }) {
  const [layers, setLayers] = useState<MinimapLayer[]>([]);
  const [viewport, setViewport] = useState<MinimapViewport>({ from: 0, to: 1 });
  const currentTotal = useRef(1);
  useLayoutEffect(() => {
    const scroller = merge.dom, configuration = new Compartment();
    let frame: number | null = null, stopped = false, invalid = true;
    const measure = () => {
      if (stopped || frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null; if (stopped) return;
        const total = Math.max(1, scroller.scrollHeight);
        currentTotal.current = total;
        setViewport({ from: scroller.scrollTop / total, to: Math.min(1, (scroller.scrollTop + scroller.clientHeight) / total) });
        if (!invalid) return;
        invalid = false;
        // A whole-file deletion has an empty right document; follow the old
        // side instead so the overview still spans the visible change.
        const followOld = merge.b.state.doc.length === 0 && merge.a.state.doc.length > 0;
        const editor = followOld ? merge.a : merge.b, doc = editor.state.doc;
        const padding = editor.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop;
        const position = (index: number) => {
          if (index >= doc.lines) return (padding + editor.contentHeight) / total;
          return (padding + editor.lineBlockAt(doc.line(Math.max(1, index + 1)).from).top) / total;
        };
        const markers = merge.chunks.map(chunk => {
          const from = followOld ? chunk.fromA : chunk.fromB;
          const to = followOld ? chunk.toA : chunk.toB;
          const first = doc.lineAt(Math.min(doc.length, from)).number - 1;
          const end = to === from ? first : doc.lineAt(Math.max(0, Math.min(doc.length, to - 1))).number;
          return { from: position(first), to: position(end),
            color: chunk.fromB === chunk.toB ? diffColors.deleted.border
              : chunk.fromA === chunk.toA ? diffColors.added.border
                : diffColors.modified.border };
        });
        setLayers([{ markers }]);
      });
    };
    const listener = EditorView.updateListener.of(update => {
      if (update.docChanged || update.geometryChanged) { invalid = true; measure(); }
    });
    // Keep this observer local to the mounted merge instance.
    merge.b.dispatch({ effects: StateEffect.appendConfig.of(configuration.of(listener)) });
    const resize = new ResizeObserver(() => { invalid = true; measure(); });
    resize.observe(scroller); resize.observe(merge.a.contentDOM); resize.observe(merge.b.contentDOM);
    scroller.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      stopped = true; if (frame !== null) cancelAnimationFrame(frame);
      merge.b.dispatch({ effects: configuration.reconfigure([]) });
      resize.disconnect(); scroller.removeEventListener("scroll", measure);
    };
  }, [merge]);
  return <DiffMinimap layers={layers} viewport={viewport}
    onNavigate={ratio => { merge.dom.scrollTop = Math.max(0, ratio * currentTotal.current - merge.dom.clientHeight / 2); }}
    onScrollBy={delta => { merge.dom.scrollTop += delta; }} />;
}
