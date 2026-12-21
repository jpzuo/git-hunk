/** Tauri invoke 的类型化封装。所有后端调用都从这里走，便于集中处理错误。 */

import { beginGitOperation, gitWriteCommands, registerRepositoryIdentity } from "./utils/gitOperationState";
import { WorkspaceSession } from "./utils/workspaceIdentity";
import { StaleWorkspaceError, isCancelledAction } from "./utils/actionErrors";
import { invoke, Channel } from "@tauri-apps/api/core";
import { documentIO } from "./documents/io";
import { discardDrafts, guardGitDocuments, guardDocuments } from "./documents/guards";
import { dirtyDocuments, refreshDocuments } from "./documents/store";
import { ActionCancelledError } from "./utils/actionErrors";
import type {
  BranchInfo,
  CatalogItemSummary,
  CommitResult,
  CommitOptions,
  FileDiff,
  RemoteInfo,
  RepoStatus,
  StageArea,
  StashInfo,
  SyncResult,
  TagInfo,
  WorkspaceSummary,
  WorkspaceInfo,
  WorktreeInfo,
  WorktreeOptions,
  WorktreeInput,
  WorktreePlan,
  WorktreeResult,
  MergeMode,
  MergePlan,
  MergeResult,
  RemoteOptions,
  PullStrategy,
  PullPlan,
  PushPlan,
  PushResult,
  FileEntry,
  FilePreviewResult,
  FileSearchResult,
  ConflictPolicy,
  TransferMode,
  ImportReport,
  DeleteReport,
  ContentSearchOptions,
  ContentSearchProgress,
  ContentSearchFile,
  ContentSearchIssue,
  LineContentMatch,
  ConflictResolution,
  ScriptGroup,
  ScriptItem,
  ScriptRunSession,
  TerminalSession,
  UpdateInfo,
  UpdateProgress,
} from "./types";
import type {
  AuthorStats,
  CommitStatisticsProgress,
  CommitDetail,
  CommitPage,
  CommitTreeEntry,
  ConflictMergeApply,
  ConflictMergeData,
  FilePair,
  FileHistoryPage,
  FileBlameHunk,
} from "./historyTypes";
import type {
  AiChangeScope,
  AiPlanEvent,
  AiPlanRequest,
  AiPlanResult,
  AiSaveProfileInput,
  AiSettingsView,
  CommitPlanProgress,
  CommitPlanRequest,
  CommitPlanResult,
} from "./ai/types";

export class GitHunkError extends Error {}

export interface FetchOptions {
  /** 为 true 时抓取全部远端，否则使用指定远端或 Git 默认远端。 */
  all?: boolean;
  /** 是否清理已从远端删除的跟踪引用。 */
  prune?: boolean;
}

const session = new WorkspaceSession();
let transitions: Promise<unknown> = Promise.resolve();
let transitionSequence = 0;
let writeEpoch = 0;
let contentSearchStarts: Promise<unknown> = Promise.resolve();
let statisticsStarts: Promise<unknown> = Promise.resolve();
const globalRepoCommands = new Set([
  "repo_open",
  "repo_discover",
  "repo_stop_script",
  "repo_list_running_scripts",
]);

export function createApi(workspace: string | null) {
  const isCurrent = session.capture(workspace);
  let sharedStatus: { epoch: number; promise: Promise<RepoStatus> } | null = null;
  async function call<T>(
    cmd: string,
    args?: Record<string, unknown>,
    retainResult = false,
  ): Promise<T> {
    const scoped = cmd.startsWith("repo_") && !globalRepoCommands.has(cmd);
    const transition = [
      "repo_open",
      "workspace_open",
      "workspace_activate",
      "workspace_switch",
      "workspace_close",
    ].includes(cmd);
    const sequence = transition ? ++transitionSequence : 0;
    if (scoped && !isCurrent()) throw new StaleWorkspaceError();
    let preparedGuard: Awaited<ReturnType<typeof guardGitDocuments>>;
    if (scoped && workspace) {
      if (["repo_discard_all_unstaged", "repo_discard_all_changes", "repo_clean_untracked"].includes(cmd)) {
        // 批量丢弃只清理真正受影响的文件草稿，不能波及已暂存内容或其它无关文档。
        const current = await invoke<RepoStatus>("repo_status", { workspace });
        const affected = cmd === "repo_clean_untracked"
          ? current.untracked.map(file => file.path)
          : cmd === "repo_discard_all_unstaged"
            ? current.unstaged.map(file => file.path)
            : [...current.staged, ...current.unstaged, ...current.untracked].map(file => file.path);
        preparedGuard = await discardDrafts(workspace, affected);
      } else {
        const documentGuard = guardGitDocuments(workspace, cmd, args);
        preparedGuard = documentGuard ? await documentGuard : undefined;
      }
    }
    if (scoped && !isCurrent()) throw new StaleWorkspaceError();
    if (cmd === "update_install" && !await guardDocuments(dirtyDocuments(), "安装更新前保存所有工作区的修改？")) throw new ActionCancelledError();
    const finishOperation = scoped && workspace && gitWriteCommands.has(cmd)
      ? beginGitOperation(workspace) : undefined;
    if (finishOperation) writeEpoch++;
    let mutateSucceeded = false;
    try {
      const invokeArgs = scoped ? { ...args, workspace } : args;
      let result: T;
      if (transition) {
        const pending = transitions
          .catch(() => {})
          .then(() => invoke<T>(cmd, invokeArgs));
        transitions = pending;
        result = await pending;
        mutateSucceeded = true;
        if (sequence !== transitionSequence) throw new StaleWorkspaceError();
        session.activate((result as { workdir: string } | null)?.workdir ?? null);
      } else {
        result = await invoke<T>(cmd, invokeArgs);
        mutateSucceeded = true;
      }
      if (transition || cmd === "repo_status") {
        const status = result as { workdir: string; repository_id?: string } | null;
        if (status?.repository_id) registerRepositoryIdentity(status.workdir, status.repository_id);
      }
      if (scoped && !isCurrent() && !retainResult) throw new StaleWorkspaceError();
      return result;
    } catch (error) {
      // 丢弃草稿后写操作失败：恢复草稿，避免失败时未保存内容不可恢复。
      if (!mutateSucceeded) preparedGuard?.rollback?.();
      if (scoped && !isCurrent() && !retainResult) throw new StaleWorkspaceError();
      if (isCancelledAction(error)) throw error;
      throw new GitHunkError(
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : String(error),
      );
    } finally {
      if (finishOperation) writeEpoch++;
      finishOperation?.();
      if (finishOperation && workspace) void refreshDocuments(workspace);
    }
  }

  return {
    isCurrent,
    readTextDocument: (path: string) => documentIO.read(workspace!, path),
    saveTextDocument: (path: string, content: string, expectedVersion: string, recreate = false) => documentIO.save(workspace!, path, content, expectedVersion, recreate),
    captureNavigation: () => {
      const sequence = transitionSequence;
      return () => sequence === transitionSequence && isCurrent();
    },
    forWorkspace: createApi,

    openRepo: (path: string) => call<RepoStatus>("repo_open", { path }),
    discoverRepo: (path: string) =>
      call<string | null>("repo_discover", { path }),
    status: () => call<RepoStatus>("repo_status"),
    sharedStatus: () => {
      if (sharedStatus?.epoch === writeEpoch) return sharedStatus.promise;
      const pending = { epoch: writeEpoch, promise: call<RepoStatus>("repo_status") };
      sharedStatus = pending;
      void pending.promise.finally(() => { if (sharedStatus === pending) sharedStatus = null; }).catch(() => {});
      return pending.promise;
    },
    fileDiff: (path: string, area: StageArea) =>
      call<FileDiff>("repo_diff_file", { path, area }),
    workdirFilePair: (path: string, area: StageArea) =>
      call<FilePair>("repo_workdir_file_pair", { path, area }),
    resolveConflict: (
      path: string,
      blockIndex: number | null,
      expectedStartLine: number | null,
      resolution: ConflictResolution,
    ) =>
      call<void>("repo_resolve_conflict", {
        path,
        blockIndex,
        expectedStartLine,
        resolution,
      }),
    conflictMergeData: (path: string) =>
      call<ConflictMergeData>("repo_conflict_merge_data", { path }),
    applyConflictMerge: (input: ConflictMergeApply) =>
      call<void>("repo_conflict_merge_apply", { input }),

    stageFile: (path: string) => call<void>("repo_stage_file", { path }),
    unstageFile: (path: string) => call<void>("repo_unstage_file", { path }),
    discardFile: (path: string, area: StageArea) =>
      call<void>("repo_discard_file", { path, area }),

    stagePaths: (paths: string[]) => call<void>("repo_stage_paths", { paths }),
    unstagePaths: (paths: string[]) =>
      call<void>("repo_unstage_paths", { paths }),
    discardPaths: (paths: string[]) =>
      call<void>("repo_discard_paths", { paths }),
    cleanUntrackedPaths: (paths: string[]) =>
      call<void>("repo_clean_untracked_paths", { paths }),
    discardAllUnstaged: () => call<SyncResult>("repo_discard_all_unstaged"),
    unstageAll: () => call<SyncResult>("repo_unstage_all"),
    sync: (strategy?: PullStrategy) =>
      call<SyncResult>("repo_sync", { strategy: strategy ?? null }),
    addToGitignore: (pattern: string) =>
      call<void>("repo_add_to_gitignore", { pattern }),

    // ---------------- 系统联动 ----------------
    openFile: (path: string) => call<void>("system_open_file", { path }),
    revealInExplorer: (path: string) =>
      call<void>("system_reveal_in_explorer", { path }),
    openTerminal: (path: string) =>
      call<void>("system_open_terminal", { path }),
    clipboardFiles: () => call<string[]>("system_clipboard_files"),

    stageHunk: (path: string, hunkIndex: number, expectedVersion: string) =>
      call<void>("repo_stage_hunk", { path, hunkIndex, expectedVersion }),
    unstageHunk: (path: string, hunkIndex: number, expectedVersion: string) =>
      call<void>("repo_unstage_hunk", { path, hunkIndex, expectedVersion }),
    discardHunk: (path: string, hunkIndex: number, expectedVersion: string) =>
      call<void>("repo_discard_hunk", { path, hunkIndex, expectedVersion }),

    commit: (message: string, options: CommitOptions = {}) => call<CommitResult>("repo_commit", { message, noVerify: options.noVerify ?? false }),
    amend: (message: string, options: CommitOptions = {}) => call<CommitResult>("repo_amend", { message, noVerify: options.noVerify ?? false }),
    undoCommit: () => call<SyncResult>("repo_undo_commit"),
    discardAllChanges: () => call<SyncResult>("repo_discard_all_changes"),
    cleanUntracked: () => call<SyncResult>("repo_clean_untracked"),
    continueOperation: () => call<SyncResult>("repo_continue_operation"),
    cancelOperation: () => call<void>("repo_cancel_operation"),
    abortOperation: () => call<SyncResult>("repo_abort_operation"),
    publishBranch: (remote?: string) =>
      call<SyncResult>("repo_publish_branch", { remote: remote ?? null }),
    abortMerge: () => call<SyncResult>("repo_abort_merge"),
    abortRebase: () => call<SyncResult>("repo_abort_rebase"),
    abortCherryPick: () => call<SyncResult>("repo_abort_cherry_pick"),

    // ---------------- 提交历史 ----------------
    history: (
      limit: number,
      skip: number,
      branch?: string | null,
      query?: string | null,
    ) =>
      call<CommitPage>("repo_history", {
        limit,
        skip,
        branch: branch ?? null,
        query: query ?? null,
      }),
    commitStatistics: (branch: string, query: string, since: number | null, until: number | null) =>
      call<AuthorStats[]>("repo_commit_statistics", { branch, query, since, until }),
    startCommitStatistics: (branch: string, query: string, since: number | null, until: number | null, onProgress: (progress: CommitStatisticsProgress) => void) => {
      const channel = new Channel<CommitStatisticsProgress>(); channel.onmessage = onProgress;
      const request = statisticsStarts.catch(() => {}).then(() => call<string>("repo_commit_statistics_start", { branch, query, since, until, onEvent: channel }, true));
      statisticsStarts = request; return request;
    },
    cancelCommitStatisticsRequest: (requestId: string) => invoke<void>("repo_commit_statistics_cancel_request", { workspace, requestId }),
    cancelCommitStatistics: () => call<void>("repo_cancel_commit_statistics"),
    commitDetail: (oid: string) =>
      call<CommitDetail>("repo_commit_detail", { oid }),
    commitTree: (oid: string, path = "") =>
      call<CommitTreeEntry[]>("repo_commit_tree", { oid, path }),
    commitFilePreview: (oid: string, path: string) =>
      call<FilePreviewResult>("repo_commit_file_preview", { oid, path }),
    fileHistory: (path: string, skip: number, limit: number) =>
      call<FileHistoryPage>("repo_file_history", { path, skip, limit }),
    fileBlame: (oid: string | null, path: string, buffer?: string | null) =>
      call<FileBlameHunk[]>("repo_file_blame", { oid, path, buffer: buffer ?? null }),
    compareFileVersions: (oldOid: string, oldPath: string, newOid: string, newPath: string) =>
      call<FilePair>("repo_compare_file_versions", { oldOid, oldPath, newOid, newPath }),
    commitFileDiff: (oid: string, path: string) =>
      call<FileDiff>("repo_commit_file_diff", { oid, path }),
    /** 提交中单个文件的修改前后完整内容（全文对比用）。 */
    commitFilePair: (oid: string, path: string) =>
      call<FilePair>("repo_commit_file_pair", { oid, path }),

    // ---------------- 分支 ----------------
    branches: () => call<BranchInfo[]>("repo_branches"),
    createBranch: (name: string, targetOid?: string) =>
      call<void>("repo_branch_create", { name, targetOid: targetOid ?? null }),
    checkoutBranch: (name: string) =>
      call<SyncResult>("repo_branch_checkout", { name }),
    deleteBranch: (name: string, force = false, deleteRemote = false) =>
      call<SyncResult>("repo_branch_delete", { name, force, deleteRemote }),
    renameBranch: (oldName: string, newName: string) =>
      call<void>("repo_branch_rename", { oldName, newName }),

    // ---------------- 远程 ----------------
    remotes: () => call<RemoteInfo[]>("repo_remotes"),
    fetch: (remote?: string, options: FetchOptions = {}) =>
      call<SyncResult>("repo_fetch", {
        remote: remote ?? null,
        all: options.all ?? false,
        prune: options.prune ?? false,
      }),
    pull: (remote?: string, branch?: string, rebase = false) =>
      call<SyncResult>("repo_pull", {
        remote: remote ?? null,
        branch: branch ?? null,
        rebase,
      }),
    push: (
      remote?: string,
      branch?: string,
      setUpstream = false,
      force = false,
    ) =>
      call<SyncResult>("repo_push", {
        remote: remote ?? null,
        branch: branch ?? null,
        setUpstream,
        force,
      }),

    // ---------------- Stash ----------------
    stashes: () => call<StashInfo[]>("repo_stashes"),
    stashSave: (
      message?: string,
      includeUntracked = false,
      keepIndex = false,
    ) =>
      call<SyncResult>("repo_stash_save", {
        message: message ?? null,
        includeUntracked,
        keepIndex,
      }),
    stashPop: (index: number) => call<SyncResult>("repo_stash_pop", { index }),
    stashApply: (index: number) =>
      call<SyncResult>("repo_stash_apply", { index }),
    stashDrop: (index: number) =>
      call<SyncResult>("repo_stash_drop", { index }),
    stashClear: () => call<SyncResult>("repo_stash_clear"),
    stashBranch: (branchName: string, index: number) =>
      call<SyncResult>("repo_stash_branch", { branchName, index }),

    // ---------------- 标签 ----------------
    tags: () => call<TagInfo[]>("repo_tags"),
    createTag: (
      name: string,
      targetOid?: string,
      message?: string,
      force?: boolean,
      pushRemote?: boolean,
    ) =>
      call<SyncResult>("repo_tag_create", {
        name,
        targetOid: targetOid ?? null,
        message: message ?? null,
        force: force ?? false,
        pushRemote: pushRemote ?? false,
      }),
    deleteTag: (name: string, deleteRemote?: boolean, remote?: string) =>
      call<SyncResult>("repo_tag_delete", {
        name,
        deleteRemote: deleteRemote ?? false,
        remote: remote ?? null,
      }),
    pushTag: (name: string, remote?: string) =>
      call<SyncResult>("repo_tag_push", { name, remote: remote ?? null }),
    pushAllTags: (remote?: string) =>
      call<SyncResult>("repo_tag_push_all", { remote: remote ?? null }),
    checkoutTag: (name: string) =>
      call<SyncResult>("repo_tag_checkout", { name }),

    // ---------------- 多工作区 ----------------
    openWorkspace: (path: string) =>
      call<RepoStatus>("workspace_open", { path }),
    activateWorkspace: (path: string) => call<WorkspaceInfo>("workspace_activate", { path }),
    recordWorkspaceVisit: () => call<void>("repo_record_visit"),
    switchWorkspace: (path: string) =>
      call<RepoStatus>("workspace_switch", { path }),
    closeWorkspace: (path: string) =>
      call<RepoStatus | null>("workspace_close", { path }),
    listWorkspaces: () => call<WorkspaceSummary[]>("workspace_list"),

    // ---------------- 仓库管理中心与项目分组 ----------------
    takeCatalogWarning: () => call<string | null>("catalog_take_warning"),
    catalogList: () => call<CatalogItemSummary[]>("catalog_list"),
    renameCatalogRepo: (path: string, alias: string | null) =>
      call<void>("catalog_repo_rename", { path, alias: alias ?? null }),
    setCatalogRepoGroup: (path: string, group: string) =>
      call<void>("catalog_repo_set_group", { path, group }),
    removeCatalogRepo: (path: string, deleteDiskFiles: boolean = false) =>
      call<void>("catalog_repo_remove", { path, deleteDiskFiles }),
    createCatalogGroup: (name: string) =>
      call<void>("catalog_group_create", { name }),
    renameCatalogGroup: (oldName: string, newName: string) =>
      call<void>("catalog_group_rename", { oldName, newName }),
    deleteCatalogGroup: (name: string) =>
      call<void>("catalog_group_delete", { name }),
    discoverWorktrees: (path: string) =>
      call<WorktreeInfo[]>("catalog_discover_worktrees", { path }),
    importWorktrees: (path: string, targetGroup: string) =>
      call<number>("catalog_import_worktrees", { path, targetGroup }),
    worktreeOptions: () => call<WorktreeOptions>("repo_worktree_options"),
    prepareMerge: (sourceRef: string, mode: MergeMode) =>
      call<MergePlan>("repo_merge_prepare", { sourceRef, mode }),
    mergeBranch: (plan: MergePlan, message: string) =>
      call<MergeResult>("repo_merge_branch", { plan, message }, true),
    remoteOptions: () => call<RemoteOptions>("repo_remote_options"),
    preparePull: (remote: string, branch: string, strategy: PullStrategy) =>
      call<PullPlan>("repo_pull_prepare", { remote, branch, strategy }, true),
    applyPull: (plan: PullPlan) => call<MergeResult>("repo_pull_apply", { plan }, true),
    preparePush: (remote: string, branch: string, mode: "normal" | "force", setUpstream: boolean) =>
      call<PushPlan>("repo_push_prepare", { remote, branch, mode, setUpstream }, true),
    applyPush: (plan: PushPlan) => call<PushResult>("repo_push_apply", { plan }, true),
    checkPush: (plan: PushPlan, repairLocal: boolean) =>
      call<PushResult>("repo_push_check", { plan, repairLocal }, true),
    prepareWorktree: (input: WorktreeInput) => call<WorktreePlan>("repo_worktree_prepare", { input }),
    // Keep the outcome of a dispatched creation even if its source workspace changes.
    createWorktree: (plan: WorktreePlan, group: string) =>
      call<WorktreeResult>("repo_worktree_create", { plan, group }, true),
    registerWorktree: (plan: WorktreePlan, group: string) =>
      call<void>("catalog_register_worktree", { plan, group }),

    // ---------------- 原生窗口控制 ----------------
    windowMinimize: () => call<void>("window_minimize"),
    windowToggleMaximize: () => call<boolean>("window_toggle_maximize"),
    windowClose: () => call<void>("window_close"),
    windowIsMaximized: () => call<boolean>("window_is_maximized"),
    windowStartDragging: () => call<void>("window_start_dragging"),

    // ---------------- 文件目录与只读预览 ----------------
    readDir: (path?: string) =>
      call<FileEntry[]>("repo_read_dir", { path: path ?? null }),
    searchFiles: (query: string) =>
      call<FileSearchResult>("repo_search_files", { query }),
    startContentSearch: (options: ContentSearchOptions, onProgress: (progress: ContentSearchProgress) => void) => {
      const channel = new Channel<ContentSearchProgress>();
      channel.onmessage = onProgress;
      // Preserve query order when filesystem setup delays a previous start.
      const request = contentSearchStarts.catch(() => {}).then(() => call<string>("repo_search_content_start", { options, onEvent: channel }, true));
      contentSearchStarts = request;
      return request;
    },
    contentSearchFiles: (searchId: string, offset: number, limit = 128, sinceVersion = 0) =>
      call<ContentSearchFile[]>("repo_search_content_files", { searchId, offset, limit, sinceVersion }),
    contentSearchMatches: (searchId: string, fileId: number, offset: number, limit = 128) =>
      call<LineContentMatch[]>("repo_search_content_matches", { searchId, fileId, offset, limit }),
    contentSearchIssues: (searchId: string, offset: number, limit = 128) =>
      call<ContentSearchIssue[]>("repo_search_content_issues", { searchId, offset, limit }),
    cancelContentSearch: (searchId: string) => invoke<void>("repo_cancel_content_search", { workspace, searchId }),
    releaseContentSearch: (searchId: string) => invoke<void>("repo_release_content_search", { workspace, searchId }),
    cancelHistorySearch: () => call<void>("repo_cancel_history_search"),
    readFile: (path: string) =>
      call<FilePreviewResult>("repo_read_file", { path }),

    // ---------------- 工作区文件写操作 ----------------
    createFile: (path: string) => call<string>("repo_fs_create_file", { path }),
    createDir: (path: string) => call<string>("repo_fs_create_dir", { path }),
    renameEntry: (path: string, newName: string) =>
      call<string>("repo_fs_rename", { path, newName }),
    copyEntries: (sources: string[], destDir: string, onConflict: ConflictPolicy = "rename") =>
      call<ImportReport>("repo_fs_copy", { sources, destDir, onConflict }),
    moveEntries: (sources: string[], destDir: string, onConflict: ConflictPolicy = "rename") =>
      call<ImportReport>("repo_fs_move", { sources, destDir, onConflict }),
    importPaths: (
      paths: string[],
      destDir: string,
      mode: TransferMode = "copy",
      onConflict: ConflictPolicy = "rename",
    ) => call<ImportReport>("repo_fs_import", { paths, destDir, mode, onConflict }),
    deleteEntries: (paths: string[], permanent = false) =>
      call<DeleteReport>("repo_fs_delete", { paths, permanent }),

    // ---------------- 项目脚本自动解析与并发执行 ----------------
    discoverScripts: () => call<ScriptGroup[]>("repo_discover_scripts"),
    runScript: (request: ScriptItem) =>
      call<ScriptRunSession>("repo_run_script", { request }),
    stopScript: (runId: string) => call<void>("repo_stop_script", { runId }),
    listRunningScripts: (workspace?: string) =>
      call<ScriptRunSession[]>("repo_list_running_scripts", { workspace: workspace ?? null }),
    createTerminal: (cols: number, rows: number) =>
      call<TerminalSession>("terminal_create", { workspace, cols, rows }),
    writeTerminal: (terminalId: string, data: string) =>
      call<void>("terminal_write", { terminalId, data }),
    resizeTerminal: (terminalId: string, cols: number, rows: number) =>
      call<void>("terminal_resize", { terminalId, cols, rows }),
    closeTerminal: (terminalId: string) =>
      call<void>("terminal_close", { terminalId }),
    listTerminals: (workspacePath: string) =>
      call<TerminalSession[]>("terminal_list", { workspace: workspacePath }),

    // ---------------- 自动更新 ----------------
    checkUpdate: () => call<UpdateInfo | null>("update_check"),
    installUpdate: (onProgress: (p: UpdateProgress) => void) => {
      const channel = new Channel<UpdateProgress>();
      channel.onmessage = onProgress;
      return call<void>("update_install", { onEvent: channel });
    },

    // ---------------- AI 提交助手 ----------------
    getAiSettings: () => call<AiSettingsView>("ai_get_settings"),
    saveAiProfile: (input: AiSaveProfileInput) =>
      call<AiSettingsView>("ai_save_profile", { profile: input }),
    deleteAiProfile: (id: string) =>
      call<AiSettingsView>("ai_delete_profile", { profileId: id }),
    selectAiProfile: (id: string) =>
      call<AiSettingsView>("ai_select_profile", { profileId: id }),
    saveAiRules: (rules: string) => call<AiSettingsView>("ai_save_rules", { rules }),
    generateAiPlan: (request: AiPlanRequest, onEvent: (event: AiPlanEvent) => void) => {
      const channel = new Channel<AiPlanEvent>();
      channel.onmessage = onEvent;
      return call<AiPlanResult>("ai_generate_plan", { request, onEvent: channel }, true);
    },
    cancelAiPlan: (requestId: string) =>
      invoke<void>("ai_cancel_plan", { requestId }).catch(error => {
        throw new GitHunkError(typeof error === "string" ? error : error instanceof Error ? error.message : String(error));
      }),
    verifyAiContext: (args: { workspace: string; scope: AiChangeScope; amend: boolean; fingerprint: string }) =>
      call<boolean>("ai_verify_context", args),
    commitPlan: async (
      args: { workspace: string; request: CommitPlanRequest },
      onEvent: (event: CommitPlanProgress) => void,
    ) => {
      const channel = new Channel<CommitPlanProgress>();
      channel.onmessage = onEvent;
      const finishOperation = beginGitOperation(args.workspace);
      writeEpoch++;
      try {
        // 单例 api 没有工作区闭包，这里必须显式传入调用方的工作区，不能走会注入闭包值的 call()。
        return await invoke<CommitPlanResult>("repo_commit_plan", {
          workspace: args.workspace,
          request: args.request,
          onEvent: channel,
        });
      } catch (error) {
        throw new GitHunkError(
          typeof error === "string"
            ? error
            : error instanceof Error
              ? error.message
              : String(error),
        );
      } finally {
        writeEpoch++;
        finishOperation();
      }
    },
  };
}

export const api = createApi(null);
export type RepositoryApi = ReturnType<typeof createApi>;
