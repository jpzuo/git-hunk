import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { RepoStatus, ChangedFile, RemoteInfo } from "../../src/types";
import "../../src/index.css";

const query = new URLSearchParams(location.search);
const path = "/fixture/repo";
const change: ChangedFile = {
  path: "file.ts",
  old_path: null,
  status: "modified",
  area: "unstaged",
  additions: 1,
  deletions: 1,
  binary: false,
  conflict_count: 0,
};
const status: RepoStatus = {
  workdir: path,
  branch: "feature/publish",
  upstream: query.has("tracks-main")
    ? "origin/main"
    : query.has("published")
      ? "origin/feature/publish"
      : null,
  needs_publish: query.has("tracks-main") || !query.has("published"),
  has_head: !query.has("unborn"),
  operation: null,
  detached: query.has("detached"),
  ahead: query.has("ahead") ? 2 : 0,
  behind: 0,
  staged: query.has("staged") ? [{ ...change, area: "staged" }] : [],
  unstaged: query.has("changed") ? [change] : [],
  untracked: [],
};
const remotes: RemoteInfo[] = query.has("no-remote")
  ? []
  : [
      { name: "origin", url: "/local/origin.git", push_url: null },
      ...(query.has("multiple")
        ? [{ name: "upstream", url: "/local/upstream.git", push_url: null }]
        : []),
    ];
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
const clone = <T,>(value: T): T => structuredClone(value);
const callbacks = new Map<number, (payload: unknown) => void>();
let callbackId = 0;

Object.assign(window, {
  isTauri: true,
  __fixture: { calls, status },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    transformCallback: (callback: (payload: unknown) => void) => {
      callbacks.set(++callbackId, callback);
      return callbackId;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      if (
        command.startsWith("repo_") &&
        ![
          "repo_discover",
          "repo_list_running_scripts",
          "repo_stop_script",
        ].includes(command) &&
        args.workspace !== path
      )
        throw new Error(`Wrong workspace: ${command} ${JSON.stringify(args)}`);
      if (command === "repo_discover") return path;
      if (
        ["workspace_open", "workspace_switch", "repo_status"].includes(command)
      )
        return clone(status);
      if (command === "workspace_list")
        return [
          {
            path,
            name: "repo",
            branch: status.branch,
            detached: status.detached,
            is_active: true,
            has_changes: status.staged.length + status.unstaged.length > 0,
          },
        ];
      if (command === "repo_remotes") return clone(remotes);
      if (command === "repo_publish_branch") {
        if (query.has("push-error"))
          throw new Error("remote rejected publishing");
        status.upstream = `${args.remote}/${status.branch}`;
        status.needs_publish = false;
        return { success: true, stdout: "published", stderr: "" };
      }
      if (command === "repo_push") {
        status.ahead = 0;
        return { success: true, stdout: "pushed", stderr: "" };
      }
      if (command === "repo_stage_file" || command === "repo_stage_paths") {
        status.staged = status.unstaged.map((file) => ({
          ...file,
          area: "staged",
        }));
        status.unstaged = [];
        return;
      }
      if (command === "repo_commit") {
        if (query.has("commit-error")) throw new Error("blocked-by-hook");
        status.staged = [];
        status.has_head = true;
        return { oid: "commit1", short_oid: "commit1", summary: args.message };
      }
      if (command === "repo_workdir_file_pair")
        return {
          path: "file.ts",
          old_path: null,
          status: "modified",
          old_content: "const old = 1;\n",
          new_content: "const next = 2;\n",
          old_exists: true,
          new_exists: true,
          binary: false,
          truncated: false,
          version_token: "displayed-version",
          additions: 1,
          deletions: 1,
          conflict_blocks: [],
          conflict_working_content: null,
          hunks: [
            {
              index: 0,
              header: "@@ -1 +1 @@",
              old_start: 1,
              old_lines: 1,
              new_start: 1,
              new_lines: 1,
              additions: 1,
              deletions: 1,
              lines: [
                {
                  kind: "deletion",
                  content: "const old = 1;",
                  old_lineno: 1,
                  new_lineno: null,
                  no_newline: false,
                },
                {
                  kind: "addition",
                  content: "const next = 2;",
                  old_lineno: null,
                  new_lineno: 1,
                  no_newline: false,
                },
              ],
            },
          ],
        };
      if (command === "repo_history")
        return { commits: [], lane_count: 1, has_more: false };
      if (command === "repo_branches")
        return [
          {
            name: status.branch,
            is_head: true,
            is_remote: false,
            upstream: status.upstream,
            target_oid: "commit1",
            target_summary: "fixture",
            ahead: 0,
            behind: 0,
          },
        ];
      if (
        [
          "catalog_list",
          "repo_stashes",
          "repo_tags",
          "repo_discover_scripts",
          "repo_read_dir",
          "repo_list_running_scripts",
        ].includes(command)
      )
        return [];
      if (command === "plugin:app|version") return "0.2.0";
      if (command === "plugin:event|listen") return 1;
      if (command === "window_is_maximized") return false;
      if (command === "plugin:dialog|message")
        return query.has("decline") ? "取消" : "确认执行";
      return null;
    },
  },
});
localStorage.setItem("git-hunk.recent-repo", path);
createRoot(document.getElementById("root")!).render(<App />);
