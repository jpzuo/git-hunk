import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { RepoStatus, ChangedFile, RemoteInfo } from "../../src/types";
import "../../src/index.css";

const query = new URLSearchParams(location.search);
const path = "/fixture/repo";
const otherPath = "/fixture/other";
const LONG_DIFF_LINES = 260;
const longOldLines = Array.from({ length: LONG_DIFF_LINES }, (_, index) => `export const value${index + 1} = ${index + 1};`);
const longNewLines = [...longOldLines];
const longChangedLines = [4, 210];
for (const line of longChangedLines) longNewLines[line - 1] = `export const updated${line} = ${line};`;
const longOldContent = `${longOldLines.join("\n")}\n`;
const longNewContent = `${longNewLines.join("\n")}\n`;
const longHunks = longChangedLines.map((line, index) => ({
  index,
  header: `@@ -${line} +${line} @@`,
  old_start: line,
  old_lines: 1,
  new_start: line,
  new_lines: 1,
  additions: 1,
  deletions: 1,
  lines: [
    { kind: "deletion", content: longOldLines[line - 1], old_lineno: line, new_lineno: null, no_newline: false },
    { kind: "addition", content: longNewLines[line - 1], old_lineno: null, new_lineno: line, no_newline: false },
  ],
}));
const hunkRailOldLines = Array.from({ length: 24 }, (_, index) => `export const row${index + 1} = ${index + 1};`);
const hunkRailNewLines = [
  "export const insertedTop1 = 1;",
  "export const insertedTop2 = 2;",
  "export const insertedTop3 = 3;",
  ...hunkRailOldLines.slice(0, 7),
  "export const row8 = \"edited\";",
  ...hunkRailOldLines.slice(8, 13),
  ...hunkRailOldLines.slice(15, 22),
];
const hunkRailOldContent = `${hunkRailOldLines.join("\n")}\n`;
const hunkRailNewContent = `${hunkRailNewLines.join("\n")}\n`;
const wholeDeleteLines = ["const removed1 = 1;", "const removed2 = 2;", "const removed3 = 3;", "const removed4 = 4;"];
const wholeDeleteContent = `${wholeDeleteLines.join("\n")}\n`;
const wholeDeleteHunks = [{
  index: 0, header: "@@ -1,4 +0,0 @@", old_start: 1, old_lines: 4, new_start: 0, new_lines: 0,
  additions: 0, deletions: 4,
  lines: wholeDeleteLines.map((content, index) => ({
    kind: "deletion" as const, content, old_lineno: index + 1, new_lineno: null, no_newline: false,
  })),
}];
const contextOldLines = Array.from({ length: 32 }, (_, index) => `const contextRow${index + 1} = ${index + 1};`);
const contextAddedLines = Array.from({ length: 5 }, (_, index) => `const insertedLine${index + 1} = ${index + 1};`);
const contextNewLines = [...contextOldLines.slice(0, 20), ...contextAddedLines, ...contextOldLines.slice(20)];
const contextOldContent = `${contextOldLines.join("\n")}\n`;
const contextNewContent = `${contextNewLines.join("\n")}\n`;
const contextHunk = {
  index: 0, header: "@@ -17,9 +17,14 @@", old_start: 17, old_lines: 9, new_start: 17, new_lines: 14,
  additions: 5, deletions: 0,
  lines: [
    ...contextOldLines.slice(16, 20).map((content, index) => ({
      kind: "context" as const, content, old_lineno: index + 17, new_lineno: index + 17, no_newline: false,
    })),
    ...contextAddedLines.map((content, index) => ({
      kind: "addition" as const, content, old_lineno: null, new_lineno: index + 21, no_newline: false,
    })),
    ...contextOldLines.slice(20, 25).map((content, index) => ({
      kind: "context" as const, content, old_lineno: index + 21, new_lineno: index + 26, no_newline: false,
    })),
  ],
};
const untrackedLines = ["const untracked1 = 1;", "const untracked2 = 2;", "const untracked3 = 3;"];
const untrackedContent = `${untrackedLines.join("\n")}\n`;
const untrackedHunks = [
  { index: 0, header: "@@ -0,0 +1,3 @@", old_start: 0, old_lines: 0, new_start: 1, new_lines: 3, additions: 3, deletions: 0, lines: [] },
];
const startDeleteOldLines = Array.from({ length: 8 }, (_, index) => `const startRow${index + 1} = ${index + 1};`);
const startDeleteOldContent = `${startDeleteOldLines.join("\n")}\n`;
const startDeleteNewContent = `${startDeleteOldLines.slice(2).join("\n")}\n`;
const startDeleteHunks = [
  { index: 0, header: "@@ -1,2 +0,0 @@", old_start: 1, old_lines: 2, new_start: 0, new_lines: 0, additions: 0, deletions: 2, lines: [] },
];
const emptyNewLines = ["const firstAdded = 1;", "const secondAdded = 2;", "const thirdAdded = 3;"];
const emptyNewContent = `${emptyNewLines.join("\n")}\n`;
const emptyHunks = [
  { index: 0, header: "@@ -0,0 +1,3 @@", old_start: 0, old_lines: 0, new_start: 1, new_lines: 3, additions: 3, deletions: 0, lines: [] },
];
const longHunkOldLines = Array.from({ length: 180 }, (_, index) => `const longRow${index + 1} = ${index + 1};`);
const longHunkNewLines = longHunkOldLines.map((line, index) => index >= 9 && index < 90 ? `const changedRow${index + 1} = ${(index + 1) * 10};` : line);
const longHunkOldContent = `${longHunkOldLines.join("\n")}\n`;
const longHunkNewContent = `${longHunkNewLines.join("\n")}\n`;
const longHunkHunks = [
  { index: 0, header: "@@ -10,81 +10,81 @@", old_start: 10, old_lines: 81, new_start: 10, new_lines: 81, additions: 81, deletions: 81, lines: [] },
];
const hunkRailHunks = [
  { index: 0, header: "@@ -0,0 +1,3 @@", old_start: 0, old_lines: 0, new_start: 1, new_lines: 3, additions: 3, deletions: 0, lines: [] },
  { index: 1, header: "@@ -8 +11 @@", old_start: 8, old_lines: 1, new_start: 11, new_lines: 1, additions: 1, deletions: 1, lines: [] },
  { index: 2, header: "@@ -14,2 +16,0 @@", old_start: 14, old_lines: 2, new_start: 16, new_lines: 0, additions: 0, deletions: 2, lines: [] },
  { index: 3, header: "@@ -23,2 +23,0 @@", old_start: 23, old_lines: 2, new_start: 23, new_lines: 0, additions: 0, deletions: 2, lines: [] },
];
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
  needs_publish: !query.has("tracks-main") && !query.has("published"),
  has_head: !query.has("unborn"),
  operation: null,
  detached: query.has("detached"),
  ahead: query.has("ahead") ? 2 : 0,
  behind: query.has("behind") ? 2 : 0,
  staged: query.has("staged")
    ? [query.has("whole-delete") ? { ...change, area: "staged", status: "deleted", additions: 0, deletions: 4 } : { ...change, area: "staged" }]
    : [],
  unstaged: query.has("changed")
    ? [query.has("whole-delete") ? { ...change, status: "deleted", additions: 0, deletions: 4 } : change]
    : [],
  untracked: query.has("hunkrail-untracked")
    ? [{ ...change, status: "untracked", area: "untracked", additions: 3, deletions: 0 }]
    : [],
};
const remotes: RemoteInfo[] = query.has("no-remote")
  ? []
  : [
      { name: "origin", url: "/local/origin.git", push_url: null },
      ...(query.has("multiple")
        ? [{ name: "upstream", url: "/local/upstream.git", push_url: null }]
        : []),
    ];
const stashFixture: Array<{ index: number; name: string; message: string; oid: string; timestamp: number }> =
  query.has("stashed")
    ? [
        { index: 0, name: "stash@{0}", message: "wip latest", oid: "c".repeat(40), timestamp: 1700000000 },
        { index: 1, name: "stash@{1}", message: "wip older", oid: "d".repeat(40), timestamp: 1699000000 },
      ]
    : [];
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
/** 资源管理器 fixture 的可变目录树：写操作会就地更新，读到的是最新状态。 */
const explorerEntries: Array<{ name: string; path: string; is_dir: boolean; is_markdown: boolean; is_image: boolean; size: number }> = [
  { name: "src", path: "src", is_dir: true, is_markdown: false, is_image: false, size: 0 },
  { name: "README.md", path: "README.md", is_dir: false, is_markdown: true, is_image: false, size: 20 },
  { name: "file.ts", path: "file.ts", is_dir: false, is_markdown: false, is_image: false, size: 20 },
  { name: "main.rs", path: "src/main.rs", is_dir: false, is_markdown: false, is_image: false, size: 20 },
];
const clone = <T,>(value: T): T => structuredClone(value);
const callbacks = new Map<number, (payload: unknown) => void>();
const eventHandlers = new Map<string, number[]>();
let callbackId = 0;
let revealCount = 0;
const snapshotOids = ["1".repeat(40), "2".repeat(40)];
let releaseSnapshot: (() => void) | undefined;
let snapshotTreeFailed = false;
let snapshotPreviewFailed = false;
let breadcrumbDirectoryFailed = false;
const documentFiles = new Map<string, string | null>();
let documentSaveRelease: (() => void) | undefined;
let hunkStageRelease: (() => void) | undefined;
let firstHunkStaged = false;
let syncFailureRelease: (() => void) | undefined;
const publishReleases = new Map<string, () => void>();
let statisticsSequence = 0;
const documentVersion = (content: string | null) => content === null ? "missing" : `version:${content}`;
const scriptsFixture = query.has("scripts");
const scriptRunRecords = new Map<string, Record<string, unknown>>();
let terminalSequence = 0;
function documentContent(workspace: unknown, file: unknown) {
  const key = `${workspace}/${file}`;
  if (query.has("imports") && !documentFiles.has(key)) {
    if (file === "file.ts") {
      documentFiles.set(key, [
        'import { helper } from "./lib";',
        'import missing from "./missing";',
        'import react from "react";',
        '// import ghost from "./ghost";',
        'const text = "import fake from \'./fake\'";',
        'export { helper as again } from "./lib";',
        "export const answer = helper;",
        "",
      ].join("\n"));
    } else if (file === "lib.ts") {
      documentFiles.set(key, "export const helper = 1;\n");
    }
  }
if (!documentFiles.has(key)) documentFiles.set(key, query.has("context-hunk") ? contextNewContent : query.has("hunkrail-untracked") ? untrackedContent : query.has("hunkrail-start-delete") ? startDeleteNewContent : query.has("hunkrail-empty") ? emptyNewContent : query.has("hunkrail-long") ? longHunkNewContent : query.has("hunkrail") ? hunkRailNewContent : query.has("longdiff") ? longNewContent : query.has("mixed-eol") ? "\uFEFFone\r\ntwo\nlast" : query.has("documents") ? String(file).endsWith(".md") ? "# Title\n\nHello Markdown\n" : "const next = 2;\n" : query.has("breadcrumbs") ? `preview: ${file}` : query.has("reveal") ? "preview" : "const next = 2;\n");
  return documentFiles.get(key)!;
}
const diskDocument = (workspace: unknown, file: unknown) => { const content = documentContent(workspace, file); return {path: String(file), content, version: documentVersion(content), exists: content !== null, read_only_reason: null}; };

Object.assign(window, {
  isTauri: true,
  __fixture: { calls, status, releaseSnapshot: () => releaseSnapshot?.(), documentFiles, releaseDocumentSave: () => documentSaveRelease?.(), releaseHunkStage: () => hunkStageRelease?.(), releaseSyncFailure: () => syncFailureRelease?.(), releasePublish: () => { for (const release of publishReleases.values()) release(); publishReleases.clear(); },
    changeDocument: (file: string, content: string | null, workspace = path) => documentFiles.set(`${workspace}/${file}`, content),
    emit: (event: string, payload: unknown) => eventHandlers.get(event)?.forEach(id => callbacks.get(id)?.({event, payload, id: 1})) },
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
      if (command === "repo_read_text_document") return diskDocument(args.workspace, args.path);
      if (query.has("documents") && command === "update_check") return {version: "0.3.0", current_version: "0.2.0", body: "Update", date: null};
      if (command === "repo_save_text_document_as") {
        const workspaceKey = String(args.workspace);
        const targetPath = String(args.path);
        const targetKey = `${workspaceKey}/${targetPath}`;
        const explorerHasTarget = query.has("explorer") && explorerEntries.some((entry) => entry.path === targetPath && !entry.is_dir);
        const exists = documentFiles.has(targetKey) || explorerHasTarget;
        if (exists && !args.overwrite) {
          return { saved: false, conflict: "exists", document: diskDocument(workspaceKey, targetPath) };
        }
        documentFiles.set(targetKey, String(args.content));
        if (query.has("explorer") && !explorerEntries.some((entry) => entry.path === targetPath)) {
          explorerEntries.push({
            name: targetPath.split("/").pop() ?? targetPath,
            path: targetPath,
            is_dir: false,
            is_markdown: targetPath.endsWith(".md"),
            is_image: false,
            size: String(args.content).length,
          });
        }
        if (!status.untracked.some((file) => file.path === targetPath)
          && !status.unstaged.some((file) => file.path === targetPath)
          && !status.staged.some((file) => file.path === targetPath)) {
          status.untracked = [{ ...change, path: targetPath, status: "untracked", area: "untracked", additions: 1, deletions: 0 }, ...status.untracked];
        }
        return { saved: true, conflict: null, document: diskDocument(workspaceKey, targetPath) };
      }
      if (command === "repo_save_text_document") {
        if (query.has("save-error")) throw new Error("模拟保存失败：没有写入权限");
        if (query.has("save-delay")) await new Promise<void>(resolve => { documentSaveRelease = resolve; });
        const disk = diskDocument(args.workspace, args.path);
        if (disk.version !== args.expectedVersion || (!disk.exists && !args.recreate)) return {saved: false, document: disk};
        documentFiles.set(`${args.workspace}/${args.path}`, String(args.content));
        status.unstaged = [{...change}];
        return {saved: true, document: diskDocument(args.workspace, args.path)};
      }
      if (
        command.startsWith("repo_") &&
        ![
          "repo_discover",
          "repo_list_running_scripts",
          "repo_stop_script",
        ].includes(command) &&
        args.workspace !== path && !((query.has("snapshot") || query.has("documents") || scriptsFixture) && args.workspace === otherPath)
      )
        throw new Error(`Wrong workspace: ${command} ${JSON.stringify(args)}`);
      if (command === "repo_discover") return path;
      if ((query.has("snapshot") || query.has("documents") || scriptsFixture) && command === "workspace_activate") {
        const target = String(args.path);
        return { workdir: target, repository_id: `${target}/.git`, branch: status.branch, detached: false, summary: { path: target, name: target === path ? "repo" : "other", original_name: "repo", project_name: "repo", branch: status.branch, detached: false, is_active: true, has_changes: false } };
      }
      if ((query.has("snapshot") || query.has("documents") || scriptsFixture) && command === "repo_status") return { ...clone(status), workdir: args.workspace };
      if (scriptsFixture && command === "repo_list_running_scripts") return [...scriptRunRecords.values()].filter((run) =>
        !args.workspace || run.workspace === args.workspace
      );
      if (scriptsFixture && command === "repo_stop_script") {
        scriptRunRecords.delete(String(args.runId));
        return null;
      }
      if (scriptsFixture && command === "repo_run_script") {
        const request = args.request as { id: string; name: string; cwd: string; display_command: string };
        const runId = `run-fixture-${scriptRunRecords.size + 1}`;
        const record = {
          run_id: runId,
          workspace: String(args.workspace),
          workdir: String(args.workspace),
          script_id: request.id,
          name: request.name,
          cwd: request.cwd,
          display_command: request.display_command,
          status: "running",
          exit_code: null,
          started_at: 0,
        };
        scriptRunRecords.set(runId, record);
        return record;
      }
      if (command === "terminal_create") {
        terminalSequence += 1;
        return {
          terminal_id: `terminal-fixture-${terminalSequence}`,
          workspace: String(args.workspace),
          cwd: String(args.workspace),
          title: `终端 ${terminalSequence}`,
        };
      }
      if (command === "terminal_close") return null;
      if (scriptsFixture && command === "repo_discover_scripts") {
        return [{
          key: "node:package.json",
          ecosystem: "node",
          source_label: "package.json",
          source_file: "package.json",
          cwd: ".",
          scripts: [{
            id: "node:.:package.json:dev",
            name: "dev",
            ecosystem: "node",
            source_label: "package.json",
            source_file: "package.json",
            cwd: ".",
            program: "pnpm",
            args: ["dev"],
            display_command: "pnpm dev",
            is_long_running: true,
          }],
        }];
      }
      if (command === "workspace_activate") return {
        workdir: path, repository_id: "/fixture/repo/.git", branch: status.branch, detached: status.detached,
        summary: { path, name: "repo", original_name: "repo", project_name: "repo", branch: status.branch, detached: status.detached, is_active: true, has_changes: null },
      };
      if (scriptsFixture && (command === "workspace_switch" || command === "workspace_open")) {
        const target = command === "workspace_switch" ? String(args.path) : path;
        return { ...clone(status), workdir: target };
      }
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
          ...((query.has("snapshot") || query.has("documents") || scriptsFixture) && query.has("two-workspaces") ? [{ path: otherPath, name: "other", branch: status.branch, detached: false, is_active: false, has_changes: false }] : []),
        ];
      if (command === "repo_remotes") return clone(remotes);
      if (command === "repo_remote_options") return {
        local: { repository_id: "/fixture/repo/.git", reference: `refs/heads/${status.branch}`, oid: "commit1" },
        remotes: remotes.map(remote => ({ name: remote.name, fetch_url: remote.url, push_urls: [remote.push_url ?? remote.url] })),
        pull_remote: status.upstream?.split("/")[0] ?? null,
        pull_branch: status.upstream?.split("/").slice(1).join("/") ?? null,
        push_remote: status.upstream?.split("/")[0] ?? (remotes.length === 1 ? remotes[0].name : null),
        push_branch: query.has("tracks-main") ? "main" : status.branch, has_upstream: !!status.upstream,
      };
      if (command === "repo_pull_prepare") {
        if (query.has("pull-error")) throw new Error("模拟拉取失败：无法连接远端");
        return {
          remote: args.remote, branch: args.branch, endpoint: `/local/${args.remote}.git`, strategy: args.strategy,
          merge: { repository_id: "/fixture/repo/.git", target_ref: `refs/heads/${status.branch}`, target_oid: "commit1",
            source_ref: `refs/remotes/${args.remote}/${args.branch}`, source_oid: "remote123456", mode: args.strategy === "ff_only" ? "ff_only" : "normal", relation: "diverged", incoming_count: 2 },
          outgoing_count: 1, rebase_has_merges: false,
        };
      }
      if (command === "repo_pull_apply") return {
        outcome: "rebased", before_oid: "commit1", after_oid: "rebased123456", conflict_count: 0, stdout: "Rebased", error: null,
      };
      if (command === "repo_push_prepare") return {
        local: { repository_id: "/fixture/repo/.git", reference: `refs/heads/${status.branch}`, oid: "commit1" },
        remote: args.remote, branch: args.branch, endpoint: `/local/${args.remote}.git`, mode: args.mode,
        set_upstream: args.setUpstream, remote_oid: status.upstream ? "remote123456" : null, ahead: 1, behind: 0,
      };
      if (command === "repo_push_apply") {
        const plan = args.plan as { remote: string; branch: string; set_upstream: boolean };
        if (query.has("push-error")) return { outcome: "rejected", stdout: "remote rejected publishing", error: null, local_error: null };
        if (plan.set_upstream) status.upstream = `${plan.remote}/${plan.branch}`;
        status.needs_publish = false; status.ahead = 0;
        return { outcome: "pushed", stdout: "Pushed", error: null, local_error: null };
      }
      if (command === "repo_push_check") return { outcome: "pushed", stdout: "Confirmed", error: null, local_error: null };

      if (command === "repo_merge_prepare") return {
        repository_id: "/fixture/repo/.git", target_ref: `refs/heads/${status.branch}`, target_oid: "commit1",
        source_ref: args.sourceRef, source_oid: "topic12345678", mode: args.mode, relation: "diverged", incoming_count: 2,
      };
      if (command === "repo_merge_branch") return {
        outcome: "merged", before_oid: "commit1", after_oid: "merge12345678", conflict_count: 0, stdout: "Merge made", error: null,
      };
      if (command === "repo_worktree_options") return {
        repository_id: "/fixture/repo/.git", main_path: path, head_oid: "abc123456789",
        branches: [
          { name: "main", reference: "refs/heads/main", oid: "abc123456789", occupied_path: path },
          { name: "available", reference: "refs/heads/available", oid: "abc123456789", occupied_path: null },
        ],
        groups: ["project"], default_group: "project",
      };
      if (command === "repo_worktree_prepare") {
        const input = args.input as { branch: string };
        return { input: args.input, repository_id: "/fixture/repo/.git", reference: `refs/heads/${input.branch}`, oid: "abc123456789" };
      }
      if (command === "repo_worktree_create") {
        const plan = args.plan as { input: { path: string; branch: string } };
        return { state: "created", path: plan.input.path, branch: plan.input.branch, error: null, catalog_error: null };
      }
      if (command === "repo_sync") {
        if (query.has("sync-delay")) await new Promise<void>(resolve => { syncFailureRelease = resolve; });
        if (query.has("sync-conflict")) {
          status.operation = "merge";
          status.unstaged = [{ ...change, status: "conflicted", conflict_count: 1 }];
          throw new Error("同步在 Fetch/整合阶段停止：state error: 远端已获取，整合暂停：conflict");
        }
        if (query.has("sync-error")) throw new Error("同步在 fetch 阶段停止：git ls-remote 失败: missing.git");
        if (query.has("push-error")) throw new Error("Fetch/整合已完成，同步在 Push 阶段停止：remote rejected");
        if (!status.upstream) {
          status.upstream = `origin/${status.branch}`;
          status.needs_publish = false;
        }
        status.ahead = 0;
        status.behind = 0;
        return { success: true, stdout: `同步完成 (${args.strategy ?? "merge"})`, stderr: "" };
      }
      if (command === "repo_publish_branch") {
        if (query.has("publish-delay") && args.workspace === path) await new Promise<void>(resolve => {
          publishReleases.set(String(args.workspace), resolve);
        });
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
      if (command === "repo_amend") {
        if (query.has("commit-error")) throw new Error("blocked-by-hook");
        status.staged = [];
        status.has_head = true;
        return { oid: "amend1", short_oid: "amend1", summary: args.message };
      }
      if (command === "repo_undo_commit") {
        if (!status.staged.length) status.staged = [{ ...change, area: "staged" }];
        return { success: true, stdout: "HEAD is now at commit0", stderr: "" };
      }
      if (command === "repo_discard_all_changes") {
        status.staged = []; status.unstaged = []; status.untracked = [];
        return { success: true, stdout: "", stderr: "" };
      }
      if (command === "repo_discard_all_unstaged") {
        status.unstaged = [];
        return { success: true, stdout: "", stderr: "" };
      }
      if (command === "repo_clean_untracked") {
        status.untracked = [];
        return { success: true, stdout: "", stderr: "" };
      }
      if (command === "repo_stash_save") {
        stashFixture.unshift({ index: 0, name: "stash@{0}", message: String(args.message ?? ""), oid: "c".repeat(40), timestamp: 1700000000 });
        stashFixture.forEach((item, i) => { item.index = i; item.name = `stash@{${i}}`; });
        status.unstaged = [];
        if (!args.keepIndex) status.staged = [];
        if (args.includeUntracked) status.untracked = [];
        return { success: true, stdout: "Saved working directory", stderr: "" };
      }
      if (command === "repo_stash_apply" || command === "repo_stash_pop" || command === "repo_stash_drop") {
        if (query.has("stash-error")) throw new Error("stash failed");
        if (command !== "repo_stash_apply") stashFixture.splice(Number(args.index), 1);
        return { success: true, stdout: command === "repo_stash_pop" ? "Popped" : command === "repo_stash_drop" ? "Dropped" : "Applied", stderr: "" };
      }
      if (command === "repo_stash_clear") { stashFixture.length = 0; return { success: true, stdout: "", stderr: "" }; }
      if (command === "repo_branch_checkout") { status.branch = String(args.name); return { success: true, stdout: `Switched to branch '${args.name}'`, stderr: "" }; }
      if (command === "repo_branch_create" || command === "repo_branch_rename") return null;
      if (command === "repo_branch_delete") return { success: true, stdout: `Deleted branch ${args.name}`, stderr: "" };
      if (command === "repo_discard_paths" || command === "repo_discard_file") {
        const paths = command === "repo_discard_paths" ? (args.paths as string[]) : [String(args.path)];
        status.unstaged = status.unstaged.filter(file => !paths.includes(file.path));
        return null;
      }
      if (command === "repo_abort_operation" || command === "repo_abort_merge" || command === "repo_abort_rebase" || command === "repo_abort_cherry_pick") {
        status.operation = null;
        return { success: true, stdout: "aborted", stderr: "" };
      }
      if (command === "repo_stage_hunk" && query.has("hunk-error")) throw new Error("模拟暂存失败");
      if (command === "repo_stage_hunk" && query.has("hunkrefresh")) {
        if (query.has("hunk-stage-delay") && !firstHunkStaged) await new Promise<void>(resolve => { hunkStageRelease = resolve; });
        if (args.hunkIndex === 0) firstHunkStaged = true;
        return null;
      }
      const refreshedHunk = query.has("hunkrefresh") && firstHunkStaged;
      if (command === "repo_workdir_file_pair" && args.area === "untracked")
        return {
          path: String(args.path),
          old_path: null,
          status: "untracked",
          old_content: "",
          new_content: documentContent(args.workspace, args.path) ?? "",
          old_exists: false,
          new_exists: true,
          binary: false,
          truncated: false,
          version_token: "untracked-version",
          additions: 3,
          deletions: 0,
          conflict_blocks: [],
          conflict_working_content: null,
          hunks: untrackedHunks,
        };
      if (command === "repo_workdir_file_pair" && query.has("hunkrail-start-delete"))
        return {
          path: String(args.path), old_path: null, status: "modified",
          old_content: startDeleteOldContent, new_content: startDeleteNewContent,
          old_exists: true, new_exists: true, binary: false, truncated: false,
          version_token: "edge-version", additions: 0, deletions: 2,
          conflict_blocks: [], conflict_working_content: null, hunks: startDeleteHunks,
        };
      if (command === "repo_workdir_file_pair" && query.has("hunkrail-empty"))
        return {
          path: String(args.path), old_path: null, status: "modified",
          old_content: "", new_content: emptyNewContent,
          old_exists: true, new_exists: true, binary: false, truncated: false,
          version_token: "edge-version", additions: 3, deletions: 0,
          conflict_blocks: [], conflict_working_content: null, hunks: emptyHunks,
        };
      if (command === "repo_workdir_file_pair" && query.has("hunkrail-long"))
        return {
          path: String(args.path), old_path: null, status: "modified",
          old_content: longHunkOldContent, new_content: longHunkNewContent,
          old_exists: true, new_exists: true, binary: false, truncated: false,
          version_token: "edge-version", additions: 81, deletions: 81,
          conflict_blocks: [], conflict_working_content: null, hunks: longHunkHunks,
        };
      if (command === "repo_workdir_file_pair" && query.has("context-hunk"))
        return {
          path: String(args.path), old_path: null, status: "modified",
          old_content: contextOldContent, new_content: contextNewContent,
          old_exists: true, new_exists: true, binary: false, truncated: false,
          version_token: "context-version", additions: 5, deletions: 0,
          conflict_blocks: [], conflict_working_content: null, hunks: [contextHunk],
        };
      if (command === "repo_workdir_file_pair" && query.has("whole-delete"))
        return {
          path: String(args.path), old_path: null, status: "deleted",
          old_content: wholeDeleteContent, new_content: "",
          old_exists: true, new_exists: false, binary: false, truncated: false,
          version_token: "deleted-version", additions: 0, deletions: 4,
          conflict_blocks: [], conflict_working_content: null, hunks: wholeDeleteHunks,
        };
      if (command === "repo_workdir_file_pair" || (query.has("snapshot") && command === "repo_commit_file_pair"))
        return {
          path: String(args.path),
          old_path: null,
          status: "modified",
          old_content: query.has("imports") && args.path === "file.ts" ? 'import old from "./lib";\nconst old = 1;\n'
            : query.has("hunkrail") ? hunkRailOldContent
            : query.has("longdiff")
              ? refreshedHunk ? `${longOldLines.map((value, index) => index === 3 ? longNewLines[index] : value).join("\n")}\n` : longOldContent
              : "const old = 1;\n",
          new_content: query.has("longdiff") ? longNewContent
            : command === "repo_workdir_file_pair" || (query.has("imports") && args.path === "file.ts") ? documentContent(args.workspace, args.path) ?? ""
            : "const next = 2;\n",
          old_exists: true,
          new_exists: true,
          binary: false,
          truncated: false,
          version_token: refreshedHunk ? "refreshed-version" : "displayed-version",
          additions: query.has("hunkrail") ? 4 : query.has("longdiff") ? refreshedHunk ? 1 : longHunks.length : 1,
          deletions: query.has("hunkrail") ? 5 : query.has("longdiff") ? refreshedHunk ? 1 : longHunks.length : 1,
          conflict_blocks: [],
          conflict_working_content: null,
          hunks: query.has("hunkrail") ? hunkRailHunks : query.has("longdiff") ? refreshedHunk ? [{ ...longHunks[1], index: 0 }] : longHunks : [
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
      if (query.has("documents") && command === "repo_read_dir") return [...(query.has("env-document") ? [".env"] : []), "file.ts", ...(query.has("imports") ? ["lib.ts"] : []), "second.txt", "README.md"].map(name => ({name, path: name, is_dir: false, is_markdown: name.endsWith(".md"), is_image: false, size: 20}));
      if (query.has("imports") && command === "repo_resolve_import") {
        const specifier = String(args.specifier);
        if (specifier === "./lib") return { status: "resolved", path: "lib.ts" };
        if (specifier === "react") return { status: "external" };
        return { status: "unresolved", reason: "not_found" };
      }
      if (query.has("reveal") && command === "repo_read_dir") {
        if (query.has("breadcrumbs")) {
          const entry = (name: string, parent = "", is_dir = false) => ({ name, path: parent ? `${parent}/${name}` : name, is_dir, is_markdown: false, is_image: false, size: 7 });
          if (args.path === "其他目录" && query.has("directory-error") && !breadcrumbDirectoryFailed) { breadcrumbDirectoryFailed = true; throw new Error("directory temporarily unavailable"); }
          if (!args.path) return [entry("目录 #1", "", true), entry("其他目录", "", true), entry("root.txt")];
          if (args.path === "目录 #1") return [entry("测试 文件.txt", "目录 #1"), entry("同级.txt", "目录 #1"), entry("子目录", "目录 #1", true)];
          if (args.path === "目录 #1/子目录") return [entry("nested.txt", "目录 #1/子目录")];
          return [];
        }
        return args.path
          ? [{ name: "测试 文件.txt", path: "目录 #1/测试 文件.txt", is_dir: false, is_markdown: false, is_image: false, size: 7 }]
          : [{ name: "目录 #1", path: "目录 #1", is_dir: true, is_markdown: false, is_image: false, size: 0 }];
      }
      // 资源管理器写操作的模拟：读目录反映最新状态，便于断言新建/删除后的界面。
      if (query.has("explorer")) {
        if (query.has("external-clipboard") && command === "system_clipboard_files") return ["C:\\incoming\\copied.txt"];
        if (command === "repo_read_dir") {
          const dir = String(args.path ?? "");
          return explorerEntries.filter((entry: { path: string }) => (dir ? entry.path.startsWith(`${dir}/`) && !entry.path.slice(dir.length + 1).includes("/") : !entry.path.includes("/")));
        }
        if (command === "repo_search_files") {
          const needle = String(args.query ?? "").toLowerCase();
          return {
            matches: explorerEntries.filter(entry => entry.name.toLowerCase().includes(needle) || entry.path.toLowerCase().includes(needle)),
            truncated: false,
          };
        }
        if (command === "repo_fs_create_file") {
          explorerEntries.push({ name: String(args.path).split("/").pop(), path: String(args.path), is_dir: false, is_markdown: false, is_image: false, size: 0 });
          return String(args.path);
        }
        if (command === "repo_fs_create_dir") {
          explorerEntries.push({ name: String(args.path).split("/").pop(), path: String(args.path), is_dir: true, is_markdown: false, is_image: false, size: 0 });
          return String(args.path);
        }
        if (command === "repo_fs_delete") {
          const paths = (args.paths as string[]) ?? [];
          for (const target of paths) {
            for (let index = explorerEntries.length - 1; index >= 0; index--) {
              const entryPath = explorerEntries[index].path;
              if (entryPath === target || entryPath.startsWith(`${target}/`)) explorerEntries.splice(index, 1);
            }
          }
          return { deleted: paths, failed: [] };
        }
        if (command === "repo_fs_rename") {
          const target = String(args.path);
          const next = `${target.slice(0, target.lastIndexOf("/") + 1)}${args.newName}`;
          const entry = explorerEntries.find((item: { path: string }) => item.path === target);
          if (entry) { entry.path = next; entry.name = String(args.newName); }
          return next;
        }
        if (command === "repo_fs_move" || command === "repo_fs_copy" || command === "repo_fs_import") {
          const destDir = String(args.destDir ?? "");
          const sources = (args.sources as string[] | undefined) ?? (args.paths as string[] | undefined) ?? [];
          const items = sources.map(source => {
            const relative = source.replace(/^(rel|abs):/, "");
            const name = relative.split(/[\\/]/).pop() ?? relative;
            const target = destDir ? `${destDir}/${name}` : name;
            const entry = explorerEntries.find((item: { path: string }) => item.path === relative);
            if (entry) { entry.path = target; }
            return { source, target_path: target, action: command === "repo_fs_move" ? "moved" : "copied" };
          });
          return { items, errors: [] };
        }
        if (command === "system_allow_external_paths") return [];
      }
      if (query.has("reveal") && command === "repo_read_file") return {
        path: args.path, name: String(args.path).split("/").pop(), text_content: query.has("breadcrumbs") ? `preview: ${args.path}` : "preview", is_binary: false, is_image: false, is_markdown: false, size: 7, line_count: 1, mime_type: null, base64_content: null,
      };
      if (query.has("reveal") && command === "system_reveal_in_explorer") {
        if (revealCount++ > 0) throw new Error("无法在文件管理器中显示文件：文件不存在");
        return null;
      }
      if (query.has("snapshot")) {
        if (command === "repo_tags") return [
          { name: "v1.0.0", target_oid: snapshotOids[0], target_summary: "first release", message: "release one", tagger: "Release Author", timestamp: 1700000000 },
          { name: "v2.0.0", target_oid: snapshotOids[1], target_summary: "second release", message: null, tagger: null, timestamp: null },
        ];
        const treeEntry = (name: string, kind = "blob", prefix = "") => ({ name, path: prefix + name, kind, oid: "a".repeat(40), file_mode: kind === "tree" ? 0o040000 : 0o100644 });
        if (command === "repo_history") return {
          commits: snapshotOids.map((oid, i) => ({ oid, short_oid: oid.slice(0, 7), summary: `snapshot commit ${i + 1}`, author_name: "Snapshot Author", author_email: "test@example.com", timestamp: 1700000000 - i, parents: i === 0 ? [snapshotOids[1]] : [], refs: [], is_head: i === 0 })), has_more: false,
        };
        if (command === "repo_commit_detail") return {
          oid: args.oid, short_oid: String(args.oid).slice(0, 7), message: "selected commit details\n\nFull commit body\n", summary: "selected commit details", author_name: "Snapshot Author", author_email: "test@example.com", timestamp: 1700000000, parents: args.oid === snapshotOids[0] ? [snapshotOids[1]] : [], files: [change], file_count: 1, additions: 1, deletions: 1,
        };
        if (command === "repo_commit_tree") {
          if (query.has("tree-error") && !snapshotTreeFailed) { snapshotTreeFailed = true; throw new Error("tree unavailable"); }
          if (query.has("slow-tree") && args.oid === snapshotOids[0]) await new Promise<void>(resolve => { releaseSnapshot = resolve; });
          if (query.has("empty-tree")) return [];
          if (args.workspace === otherPath) return [treeEntry("other.txt")];
          return args.path ? [treeEntry("unchanged.ts", "blob", "src/")] : [treeEntry("src", "tree"), treeEntry(".hidden"), treeEntry("deleted.txt"), treeEntry("README.md"), treeEntry("image.png"), treeEntry("large.dat"), treeEntry("module", "gitlink")];
        }
        if (command === "repo_commit_file_preview") {
          if (query.has("preview-error") && !snapshotPreviewFailed) { snapshotPreviewFailed = true; throw new Error("blob unavailable"); }
          if (query.has("slow-preview") && args.path === "deleted.txt") await new Promise<void>(resolve => { releaseSnapshot = resolve; });
          const is_markdown = args.path === "README.md"; const is_image = args.path === "image.png"; const is_binary = args.path === "large.dat";
          return { path: args.path, name: String(args.path).split("/").pop(), text_content: is_markdown ? "# Historical README" : is_image || is_binary ? null : `historical version ${args.oid === snapshotOids[0] ? 1 : 2} — ${args.path}`, is_binary, is_markdown, is_image, size: 64, line_count: 1, mime_type: is_image ? "image/png" : null, base64_content: is_image ? "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1XkAAAAASUVORK5CYII=" : null };
        }
        if (command === "repo_read_file") return { path: args.path, name: "file.ts", text_content: "current workspace version", is_binary: false, is_image: false, is_markdown: false, size: 25, line_count: 1 };
      }
      if (query.has("stashed") && command === "repo_stash_detail") return {
        oid: args.oid, short_oid: String(args.oid).slice(0, 7), message: "stashed changes\n", summary: "stashed changes",
        author_name: "Fixture Author", author_email: "fixture@example.com", timestamp: 1700000000, parents: [],
        files: [{ ...change, path: "stashed.ts", status: "modified" }, { ...change, path: "added.ts", status: "added", additions: 2, deletions: 0 }],
        file_count: 2, additions: 3, deletions: 1,
      };
      if (query.has("stashed") && command === "repo_stash_file_pair" && args.path === "added.ts") return {
        path: "added.ts", old_path: null, status: "added",
        old_content: "", new_content: "const stashedNew = 1;\nconst stashedSecond = 2;\n",
        old_exists: false, new_exists: true, binary: false, truncated: false,
        version_token: "stash-added-version", additions: 2, deletions: 0,
        conflict_blocks: [], conflict_working_content: null,
        hunks: [{
          index: 0, header: "@@ -0,0 +1,2 @@", old_start: 0, old_lines: 0, new_start: 1, new_lines: 2,
          additions: 2, deletions: 0,
          lines: [
            { kind: "addition", content: "const stashedNew = 1;", old_lineno: null, new_lineno: 1, no_newline: false },
            { kind: "addition", content: "const stashedSecond = 2;", old_lineno: null, new_lineno: 2, no_newline: false },
          ],
        }],
      };
      if (query.has("stashed") && command === "repo_stash_file_pair") return {
        path: String(args.path), old_path: null, status: "modified",
        old_content: "const stashedBefore = 1;\n", new_content: "const stashedAfter = 1;\n",
        old_exists: true, new_exists: true, binary: false, truncated: false,
        version_token: "stash-version", additions: 1, deletions: 1,
        conflict_blocks: [], conflict_working_content: null,
        hunks: [{
          index: 0, header: "@@ -1 +1 @@", old_start: 1, old_lines: 1, new_start: 1, new_lines: 1,
          additions: 1, deletions: 1,
          lines: [
            { kind: "deletion", content: "const stashedBefore = 1;", old_lineno: 1, new_lineno: null, no_newline: false },
            { kind: "addition", content: "const stashedAfter = 1;", old_lineno: null, new_lineno: 1, no_newline: false },
          ],
        }],
      };
      if (query.has("stashed") && command === "repo_commit_detail") return {
        oid: args.oid, short_oid: String(args.oid).slice(0, 7), message: "stashed changes\n", summary: "stashed changes",
        author_name: "Fixture Author", author_email: "fixture@example.com", timestamp: 1700000000, parents: [],
        files: [{ ...change, path: "stashed.ts", status: "modified" }], file_count: 1, additions: 1, deletions: 1,
      };
      if (query.has("stashed") && command === "repo_commit_file_pair") return {
        path: String(args.path), old_path: null, status: "modified",
        old_content: "const stashedBefore = 1;\n", new_content: "const stashedAfter = 1;\n",
        old_exists: true, new_exists: true, binary: false, truncated: false,
        version_token: "stash-version", additions: 1, deletions: 1,
        conflict_blocks: [], conflict_working_content: null,
        hunks: [{
          index: 0, header: "@@ -1 +1 @@", old_start: 1, old_lines: 1, new_start: 1, new_lines: 1,
          additions: 1, deletions: 1,
          lines: [
            { kind: "deletion", content: "const stashedBefore = 1;", old_lineno: 1, new_lineno: null, no_newline: false },
            { kind: "addition", content: "const stashedAfter = 1;", old_lineno: null, new_lineno: 1, no_newline: false },
          ],
        }],
      };
      if (command === "repo_history")
        return { commits: [], has_more: false };
      if (command === "repo_file_blame") return query.has("pending-blame") ? [
        {start_line:1,line_count:1,oid:"0".repeat(40),author:"未提交",email:"",timestamp:1700000000,summary:"工作区尚未提交"},
      ] : [
        {start_line:1,line_count:1,oid:"a".repeat(40),author:"Fixture Author",email:"fixture@example.com",timestamp:1700000000,summary:"fixture blame"},
      ];
      if (command === "repo_file_history") return {entries:[
        {path:args.path,commit:{oid:"a".repeat(40),short_oid:"aaaaaaa",summary:"fixture file change",author_name:"Fixture Author",author_email:"fixture@example.com",timestamp:1700000000,parents:[],refs:[],is_head:true}},
      ],has_more:false};
      if (command === "repo_commit_statistics_start") {
        const requestId = `stats-fixture-${++statisticsSequence}`;
        calls[calls.length-1].args.requestId=requestId;
        const rows = query.has("tiny-authors") ? [
          {name:"Large",email:"large@example.com",commits:10000,additions:10000,deletions:5000,line_commits_done:1,line_commits_total:1},
          {name:"Tiny",email:"tiny@example.com",commits:1,additions:1,deletions:0,line_commits_done:1,line_commits_total:1},
          {name:"Bob",email:"bob@example.com",commits:500,additions:500,deletions:200,line_commits_done:1,line_commits_total:1},
        ] : [
          {name:"Alice",email:"alice@example.com",commits:24,additions:1024,deletions:320,line_commits_done:1,line_commits_total:1},
          {name:"Bob",email:"bob@example.com",commits:10,additions:128,deletions:160,line_commits_done:1,line_commits_total:1},
          {name:"陈晨",email:"chen@example.com",commits:6,additions:90,deletions:35,line_commits_done:1,line_commits_total:1},
        ];
        const channel = args.onEvent as {id:number};
        const send = (index:number,event:unknown) => callbacks.get(channel.id)?.({index,message:event});
        send(0,{request_id:requestId,sequence:1,state:"scanning",scanned:1,total:null,completed:0,rows:[],error:null});
        if(query.has("slow-statistics")) await new Promise<void>(resolve=>setTimeout(resolve,500));
        const pendingRows=rows.map(row=>({...row,additions:0,deletions:0,line_commits_done:0}));
        send(1,{request_id:requestId,sequence:2,state:"lines",scanned:40,total:40,completed:0,rows:pendingRows,error:null});
        if(query.has("slow-statistics")) await new Promise<void>(resolve=>setTimeout(resolve,500));
        send(2,{request_id:requestId,sequence:3,state:"lines",scanned:40,total:40,completed:40,rows,error:null});
        send(3,{request_id:requestId,sequence:4,state:"complete",scanned:40,total:40,completed:40,rows,error:null});
        return requestId;
      }
      if (command === "repo_commit_statistics_cancel_request") return;
      if (command === "repo_commit_statistics") return [];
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
          ...(query.has("merge") || query.has("branches") ? [
            ...(status.branch !== "topic" ? [{ name: "topic", is_head: false, is_remote: false, upstream: null, target_oid: "topic12345678", target_summary: "topic", ahead: 0, behind: 0 }] : []),
            { name: "origin/topic", is_head: false, is_remote: true, upstream: null, target_oid: "topic12345678", target_summary: "remote topic", ahead: 0, behind: 0 },
          ] : []),
        ];
      if (command === "repo_stashes") return clone(stashFixture);
      if (
        [
          "catalog_list",
          "repo_tags",
          "repo_discover_scripts",
          "repo_read_dir",
          "repo_list_running_scripts",
          "terminal_list",
        ].includes(command)
      )
        return [];
      if (command === "plugin:app|version") return "0.2.0";
      if (command === "plugin:event|listen") {
        const event = String(args.event); eventHandlers.set(event, [...(eventHandlers.get(event) ?? []), Number(args.handler)]); return Number(args.handler);
      }
      if (command === "window_is_maximized") return false;
      if (command === "plugin:dialog|message")
        return query.has("decline") ? "取消" : "确认执行";
      return null;
    },
  },
});
localStorage.setItem("git-hunk.recent-repo", path);
if (query.has("two-workspaces")) {
  localStorage.setItem("git-hunk.open-workspaces", JSON.stringify([path, otherPath]));
  localStorage.setItem("git-hunk.active-workspace", path);
}
createRoot(document.getElementById("root")!).render(<App />);
