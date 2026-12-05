import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "../../src/api";
import { GlobalSearchPanel, createDefaultGlobalSearchState } from "../../src/components/GlobalSearchPanel";
import type { ContentSearchProgress } from "../../src/types";
import "../../src/index.css";
const callbacks = new Map<number, (data: unknown) => void>();
const calls: { command: string; args: Record<string, unknown> }[] = [];
const tasks = new Map<string, { channel: number; index: number; complete: boolean; query: string }>();
const selections: { path: string; line: number; column: number }[] = [];
const singleMatch = new URLSearchParams(location.search).has("single");
let nextId = 0, nextCallback = 0;
function emit(id: string, state: ContentSearchProgress["state"]) {
  const task = tasks.get(id)!;
  if (state === "completed") task.complete = true;
  callbacks.get(task.channel)?.({ index: task.index++, message: { search_id: id, version: task.index, state, searched_files: task.complete ? 300 : 1, total_files: task.complete ? 300 : 1, total_matches: task.complete ? (singleMatch ? 300 : 10598) : (singleMatch ? 1 : 200), skipped_binary: 0, skipped_encoding: 0, failed_files: 0, error: null } });
}
Object.assign(window, {
  __search: { calls, selections, finish: (id: string) => emit(id, "completed"), stale: (id: string) => emit(id, "completed") },
  __TAURI_INTERNALS__: {
    transformCallback: (callback: (data: unknown) => void) => { callbacks.set(++nextCallback, callback); return nextCallback; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      if (command === "workspace_activate") return { workdir: args.path, repository_id: `${args.path}/.git`, summary: {} };
      if (command === "repo_search_content_start") {
        const id = String(++nextId);
        tasks.set(id, { channel: (args.onEvent as { id: number }).id, index: 0, complete: false, query: (args.options as { query: string }).query });
        emit(id, "running"); // Deliberately deliver progress before start resolves.
        return id;
      }
      const id = args.searchId as string;
      if (command === "repo_search_content_files") {
        const task = tasks.get(id)!;
        const count = task.complete ? 300 : 1;
        if (Number(args.sinceVersion) >= (task.complete ? 2 : 1)) return [];
        return Array.from({ length: Math.max(0, Math.min(args.limit as number, count - (args.offset as number))) }, (_, i) => {
          const fileId = (args.offset as number) + i;
          return { id: fileId, path: `src/file-${fileId}.ts`, name: `file-${fileId}.ts`, is_markdown: false, is_image: false, record_count: singleMatch ? 1 : fileId === 0 ? (task.complete ? 10000 : 200) : 2, match_count: singleMatch ? 1 : fileId === 0 ? (task.complete ? 10000 : 200) : 2 };
        });
      }
      if (command === "repo_search_content_matches") {
        const task = tasks.get(id)!;
        const count = singleMatch ? 1 : args.fileId === 0 ? (task.complete ? 10000 : 200) : 2;
        return Array.from({ length: Math.max(0, Math.min(args.limit as number, count - (args.offset as number))) }, (_, i) => ({ line_number: (args.offset as number) + i + 1, column: 1, line_text: `${task.query} line ${(args.offset as number) + i + 1}`, ranges: [{ start: 0, end: task.query.length }], truncated_left: false, truncated_right: false }));
      }
      if (command === "repo_cancel_content_search") { emit(id, "stopped"); return null; }
      return null;
    },
  },
});
function Fixture() {
  const [workdir, setWorkdir] = useState("/search");
  const [state, setState] = useState(createDefaultGlobalSearchState);
  return <div className="flex h-screen flex-col"><button onClick={async () => { await createApi(null).activateWorkspace("/other"); setWorkdir("/other"); }}>切换工作区</button><div className="min-h-0 w-[420px] flex-1"><GlobalSearchPanel workdir={workdir} searchState={state} onSearchStateChange={setState} activePath={null} onSelectMatch={(path, line, column) => selections.push({ path, line, column })}/></div></div>;
}
await createApi(null).activateWorkspace("/search");
createRoot(document.getElementById("root")!).render(<StrictMode><Fixture/></StrictMode>);
