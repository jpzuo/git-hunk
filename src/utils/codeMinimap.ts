import type { EditorView } from "@codemirror/view";
import type { MinimapViewport } from "../components/DiffMinimap";

/** Use logical lines for the map; editor geometry handles wrapping and merge spacers. */
export function readCodeViewport(view: EditorView): MinimapViewport {
  const doc = view.state.doc;
  const y = Math.max(0, view.scrollDOM.getBoundingClientRect().top - view.documentTop);
  const at = (height: number) => {
    if (height >= view.contentHeight) return 1;
    const block = view.lineBlockAtHeight(Math.max(0, height));
    const line = doc.lineAt(Math.min(doc.length, block.from));
    return Math.min(1, (line.number - 1 + Math.max(0, Math.min(1, (height - block.top) / Math.max(1, block.height)))) / doc.lines);
  };
  return { from: at(y), to: at(y + view.scrollDOM.clientHeight) };
}

export function scrollCodeToRatio(view: EditorView, ratio: number) {
  const index = Math.max(0, Math.min(view.state.doc.lines - 1, ratio * view.state.doc.lines));
  const block = view.lineBlockAt(view.state.doc.line(Math.floor(index) + 1).from);
  const padding = view.documentTop - view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.scrollTop;
  view.scrollDOM.scrollTop = Math.max(0, block.top + (index % 1) * block.height + padding - view.scrollDOM.clientHeight / 2);
}
