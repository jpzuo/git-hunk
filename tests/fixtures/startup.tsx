import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import "../../src/index.css";

const count = Number(new URLSearchParams(location.search).get("count") ?? 10);
const active = "/startup/active";
const paths = ["/startup/slow", active, ...Array.from({ length: Math.max(count - 2, 0) }, (_, index) => `/startup/other-${index}`)];
localStorage.setItem("git-hunk.open-workspaces", JSON.stringify(paths));
localStorage.setItem("git-hunk.active-workspace", active);
const calls: { command: string; args: Record<string, unknown> }[] = [];
const opened = new Set<string>();
const callbacks = new Map<number, (payload: unknown) => void>();
let callbackId = 0;
let releaseStatus!: () => void;
let statusReleased = false;
const pendingStatus = new Promise<void>(resolve => { releaseStatus = () => { statusReleased = true; resolve(); }; });
let holdPath: string | null = null;
let releaseActivation: (() => void) | null = null;
const summary = (path: string) => ({ path, name: path.split("/").pop(), original_name: path.split("/").pop(), branch: "main", detached: false, is_active: path === active, has_changes: null });
const status = (path: string) => ({ workdir: path, repository_id: `${path}/.git`, branch: "main", detached: false, has_head: true, operation: null, upstream: null, needs_publish: true, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], details_loaded: false });
Object.assign(window, {
  isTauri: true,
  __startup: {
    calls, releaseStatus,
    holdActivation: (path: string) => { holdPath = path; },
    releaseActivation: () => releaseActivation?.(),
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: (callback: (payload: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      if (command === "workspace_activate") {
        const path = args.path as string;
        if (holdPath === path) { holdPath = null; await new Promise<void>(resolve => { releaseActivation = resolve; }); }
        opened.add(path);
        return { workdir: path, repository_id: `${path}/.git`, branch: "main", detached: false, summary: summary(path) };
      }
      if (command === "repo_status") {
        const path = args.workspace as string;
        if (path === active && !statusReleased) await pendingStatus;
        return status(path);
      }
      if (command === "workspace_list") return [...opened].map(summary);
      if (command === "workspace_close") { opened.delete(args.path as string); return null; }
      if (command === "repo_read_dir") return [{ name: "README.md", path: "README.md", is_dir: false, is_markdown: true, is_image: false, size: 12 }];
      if (command === "repo_history") return { commits: [], has_more: false };
      if (command === "terminal_list") return [];
      if (["repo_branches", "repo_stashes", "repo_tags", "repo_list_running_scripts", "repo_discover_scripts", "catalog_list"].includes(command)) return [];
      if (command === "plugin:app|version") return "0.2.0";
      if (command === "plugin:event|listen") return 1;
      if (command === "window_is_maximized") return false;
      return null;
    },
  },
});
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
