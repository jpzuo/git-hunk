import { useRef, type ReactNode } from "react";
import type { EditorTab } from "../types";

/** Inactive editable diff tabs keep their editor instances (DOM + layout) up to this bound. */
export const MAX_LIVE_DIFF_EDITORS = 6;

/**
 * Mounts every open editable diff tab and only toggles visibility for the active one,
 * so switching tabs does not rebuild the CodeMirror MergeView of either side.
 * Hidden panes stay laid out (visibility, not display) so editor measurement stays valid.
 */
export function WorkdirDiffTabs({ tabs, activeId, render }: {
  tabs: EditorTab[];
  activeId: string | null;
  render: (tab: EditorTab) => ReactNode;
}) {
  const order = useRef<string[]>([]);
  const seen = order.current;
  for (const tab of tabs) if (!seen.includes(tab.id)) seen.push(tab.id);
  for (const id of [...seen]) if (!tabs.some((tab) => tab.id === id)) seen.splice(seen.indexOf(id), 1);
  if (activeId && seen.includes(activeId)) {
    seen.splice(seen.indexOf(activeId), 1);
    seen.push(activeId);
  }
  // Least recently used tabs beyond the bound are unmounted; their document state,
  // history and scroll position are already preserved by the document store.
  const live = new Set(seen.slice(-MAX_LIVE_DIFF_EDITORS));
  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      {tabs.filter((tab) => live.has(tab.id)).map((tab) => {
        const active = tab.id === activeId;
        return (
          <div key={tab.id} aria-hidden={!active} className={`absolute inset-0 flex min-h-0 min-w-0 flex-col ${active ? "" : "invisible pointer-events-none"}`}>
            {render(tab)}
          </div>
        );
      })}
    </div>
  );
}
