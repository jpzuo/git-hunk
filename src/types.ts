/** 与 Rust 侧 `model.rs` 一一对应的前端类型。 */

export type FileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflicted"
  | "type_change";

export type StageArea = "staged" | "unstaged" | "untracked";

export type FileAction = "stage" | "unstage" | "discard";
export interface GitFileTarget { path: string; area: StageArea }
export interface GitHunkTarget extends GitFileTarget { index: number; expectedVersion: string }

/** 分支选择器打开时的操作意图。 */
export type BranchActionMode = "manage" | "checkout" | "create" | "rename" | "delete";

export type MergeMode = "normal" | "no_ff" | "ff_only";
export type RemoteAction = "pull" | "pullRebase" | "pullFastForward" | "push" | "pushForce" | "publish" | "sync";
export type PullStrategy = "merge" | "rebase" | "ff_only";
export interface LocalBranch { repository_id: string; reference: string; oid: string }
export interface RemoteOptions {
  local: LocalBranch;
  remotes: { name: string; fetch_url: string; push_urls: string[] }[];
  pull_remote: string | null; pull_branch: string | null;
  push_remote: string | null; push_branch: string | null; has_upstream: boolean;
}
export interface PullPlan {
  remote: string; branch: string; endpoint: string; strategy: PullStrategy;
  merge: MergePlan; outgoing_count: number; rebase_has_merges: boolean;
}
export interface PushPlan {
  local: LocalBranch; remote: string; branch: string; endpoint: string;
  mode: "normal" | "force"; set_upstream: boolean; remote_oid: string | null;
  ahead: number | null; behind: number | null;
}
export interface PushResult {
  outcome: "pushed" | "rejected" | "unknown" | "unchanged" | "changed";
  stdout: string; error: string | null; local_error: string | null;
}
export interface MergePlan {
  repository_id: string;
  target_ref: string;
  target_oid: string;
  source_ref: string;
  source_oid: string;
  mode: MergeMode;
  relation: "up_to_date" | "fast_forward" | "diverged" | "unrelated";
  incoming_count: number;
}
export interface MergeResult {
  outcome: "up_to_date" | "fast_forwarded" | "merged" | "conflicted" | "needs_commit" | "failed" | "rebased" | "rebase_paused";
  before_oid: string;
  after_oid: string;
  conflict_count: number;
  stdout: string;
  error: string | null;
}

export type ConflictResolution = "current" | "incoming" | "both";

export interface ChangedFile {
  path: string;
  old_path: string | null;
  status: FileStatus;
  area: StageArea;
  additions: number;
  deletions: number;
  binary: boolean;
  conflict_count: number;
}

export interface RepoStatus {
  details_loaded?: boolean;
  repository_id?: string;
  needs_publish?: boolean;
  upstream?: string | null;
  has_head?: boolean;
  operation?: string | null;
  workdir: string;
  branch: string | null;
  detached: boolean;
  ahead: number;
  behind: number;
  staged: ChangedFile[];
  unstaged: ChangedFile[];
  untracked: ChangedFile[];
}

export type HunkLineKind = "context" | "addition" | "deletion";

export interface HunkLine {
  kind: HunkLineKind;
  content: string;
  old_lineno: number | null;
  new_lineno: number | null;
  no_newline: boolean;
}

export interface Hunk {
  index: number;
  header: string;
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: HunkLine[];
  additions: number;
  deletions: number;
}

export interface FileDiff {
  version_token?: string | null;
  path: string;
  old_path: string | null;
  status: FileStatus;
  area: StageArea;
  binary: boolean;
  hunks: Hunk[];
  additions: number;
  deletions: number;
  truncated: boolean;
}

export interface CommitResult {
  oid: string;
  short_oid: string;
  summary: string;
}

export interface RepoOpenResult {
  status: RepoStatus;
}

// ---------------------------------------------------------------------------
// 扩展能力类型：分支、Stash、Tag、Remote
// ---------------------------------------------------------------------------

export interface BranchInfo {
  name: string;
  is_head: boolean;
  is_remote: boolean;
  upstream: string | null;
  target_oid: string;
  target_summary: string;
  ahead: number;
  behind: number;
}

export interface StashInfo {
  index: number;
  name: string;
  message: string;
  oid: string;
  timestamp: number;
}

export interface TagInfo {
  name: string;
  target_oid: string;
  target_summary: string;
  message: string | null;
  tagger: string | null;
  timestamp: number | null;
}

export interface RemoteInfo {
  name: string;
  url: string | null;
  push_url: string | null;
}

export interface SyncResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

// ---------------------------------------------------------------------------
// 通知（VS Code 的进度通知 + 操作按钮）
// ---------------------------------------------------------------------------

export interface NotificationAction {
  label: string;
  run: () => void | Promise<void>;
}

export interface NotificationInput {
  /** 复用的通知 id；不传时自动生成。 */
  id?: string;
  kind: "info" | "error";
  text: string;
  detail?: string;
  /** 为 true 时常驻并显示进度指示，直到调用方关闭。 */
  progress?: boolean;
  actions?: NotificationAction[];
  /** 归属工作区；切换工作区后旧通知仍可读。 */
  source?: string | null;
}

export interface AppNotification extends Omit<NotificationInput, "id"> {
  id: string;
  actions: NotificationAction[];
  source: string | null;
}

// ---------------------------------------------------------------------------
// 多工作区类型
// ---------------------------------------------------------------------------

export interface WorkspaceSummary {
  path: string;
  name: string;
  project_name?: string;
  original_name?: string;
  alias?: string | null;
  group?: string | null;
  branch: string | null;
  detached: boolean;
  is_active: boolean;
  has_changes: boolean | null;
  restore_state?: "pending" | "opening" | "ready" | "unavailable";
  restore_error?: string;
}

export interface WorkspaceInfo {
  workdir: string;
  repository_id: string;
  branch: string | null;
  detached: boolean;
  summary: WorkspaceSummary;
}

// ---------------------------------------------------------------------------
// 仓库统一管理中心与项目分组类型
// ---------------------------------------------------------------------------

export interface CatalogRepo {
  path: string;
  alias: string | null;
  group: string;
  last_opened: number;
  is_pinned: boolean;
}

export interface CatalogGroup {
  name: string;
  order: number;
}

export interface CatalogItemSummary {
  path: string;
  display_name: string;
  original_name: string;
  alias: string | null;
  group: string;
  last_opened: number;
  is_pinned: boolean;
  is_open: boolean;
  is_active: boolean;
  current_branch: string | null;
  has_changes: boolean;
  worktree_count: number;
  is_worktree?: boolean;
  is_main_worktree?: boolean;
  linked_worktrees?: WorktreeInfo[];
}

export interface WorktreeInfo {
  path: string;
  name: string;
  head_oid: string;
  branch: string | null;
  is_main: boolean;
}

export interface WorktreeOptions {
  repository_id: string;
  main_path: string;
  head_oid: string;
  branches: { name: string; reference: string; oid: string; occupied_path: string | null }[];
  groups: string[];
  default_group: string;
}
export interface WorktreeInput {
  mode: "new_branch" | "existing_branch";
  branch: string;
  start_ref: string;
  path: string;
}
export interface WorktreePlan {
  input: WorktreeInput;
  repository_id: string;
  reference: string;
  oid: string;
}
export interface WorktreeResult {
  state: "created" | "failed" | "uncertain";
  path: string;
  branch: string;
  error: string | null;
  catalog_error: string | null;
}

// ---------------- 工作区文件目录与只读预览 ----------------

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_markdown: boolean;
  is_image: boolean;
  size: number;
}

export interface FileSearchResult {
  matches: FileEntry[];
  truncated: boolean;
}

export type ImportUnresolvedReason = "not_found" | "outside_workspace" | "blocked";
export type ImportResolution =
  | { status: "resolved"; path: string }
  | { status: "external" }
  | { status: "unresolved"; reason: ImportUnresolvedReason };

/** 目标同名时的处理策略。 */
export type ConflictPolicy = "rename" | "overwrite" | "skip";

/** 导入/移动方式：外部路径永远复制，`move` 仅对工作区内条目生效。 */
export type TransferMode = "copy" | "move";

export type ImportAction = "copied" | "moved" | "skipped" | "overwritten";

export interface ImportItem {
  source: string;
  target_path: string;
  action: ImportAction;
}

export interface ImportReport {
  items: ImportItem[];
  errors: string[];
}

export interface DeleteFailure {
  path: string;
  error: string;
}

export interface DeleteReport {
  deleted: string[];
  failed: DeleteFailure[];
}

export interface ContentSearchOptions {
  query: string;
  case_sensitive?: boolean;
  whole_word?: boolean;
  use_regex?: boolean;
  include_pattern?: string;
  exclude_pattern?: string;
  use_ignore_files?: boolean;
}

export interface MatchRange {
  start: number;
  end: number;
}

export interface LineContentMatch {
  line_number: number;
  column: number;
  line_text: string;
  truncated_left: boolean;
  truncated_right: boolean;
  ranges: MatchRange[];
}

export interface ContentSearchProgress {
  search_id: string;
  version: number;
  state: "running" | "completed" | "stopped" | "partial" | "failed";
  searched_files: number;
  total_files: number;
  total_matches: number;
  skipped_binary: number;
  skipped_encoding: number;
  failed_files: number;
  error: string | null;
}

export interface ContentSearchFile {
  id: number;
  path: string;
  name: string;
  is_markdown: boolean;
  is_image: boolean;
  match_count: number;
  record_count: number;
}

export interface ContentSearchIssue { path: string; reason: string }

export interface SearchHighlightSpec {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  activeLine?: number;
  activeColumn?: number;
}

export interface FilePreviewResult {
  path: string;
  name: string;
  is_binary: boolean;
  is_image: boolean;
  is_markdown: boolean;
  mime_type?: string;
  text_content?: string;
  base64_content?: string;
  size: number;
  line_count?: number;
}

// ---------------- 全局多标签页系统 (VS Code 风格) ----------------

export type TabKind = "preview" | "commit-preview" | "commit-version-diff" | "workdir-diff" | "commit-diff" | "stash-diff" | "conflict-workspace";

export interface CommitOptions {
  noVerify?: boolean;
}

export interface EditorTab {
  id: string;
  kind: TabKind;
  title: string;
  subtitle?: string;
  path: string;
  isReadOnly?: boolean;
  isDirty?: boolean;
  statusKind?: FileStatus;
  statusLabel?: string;
  /** 尚未落盘的临时文件；`path` 为虚拟标识，不参与工作区路径解析。 */
  untitled?: boolean;

  // 专属上下文载荷
  workdirArea?: StageArea;
  commitOid?: string;
  commitOldOid?: string;
  compareOldPath?: string;
  stashOid?: string;
  stashIndex?: number;
  targetLine?: number;
  targetColumn?: number;
  jumpNonce?: number;
  searchHighlight?: SearchHighlightSpec;
}

// ---------------- 多语言项目脚本与内置运行器 ----------------

export interface ScriptItem {
  id: string;
  name: string;
  ecosystem: string;
  source_label: string;
  source_file: string;
  cwd: string;
  program: string;
  args: string[];
  display_command: string;
  detail?: string | null;
  is_long_running: boolean;
}

export interface ScriptGroup {
  key: string;
  ecosystem: string;
  source_label: string;
  source_file: string;
  cwd: string;
  package_manager?: string | null;
  scripts: ScriptItem[];
}

export interface ScriptRunSession {
  run_id: string;
  /** 该运行实例所属工作区（规范化路径）。 */
  workspace: string;
  workdir: string;
  script_id: string;
  name: string;
  cwd: string;
  display_command: string;
  status: string;
  exit_code: number | null;
  started_at: number;
}

export interface TerminalSession {
  terminal_id: string;
  workspace: string;
  cwd: string;
  title: string;
}

export interface TerminalOutputEvent {
  terminal_id: string;
  workspace: string;
  data: string;
}

export interface TerminalExitEvent {
  terminal_id: string;
  workspace: string;
  exit_code: number | null;
}

export interface ScriptOutputEvent {
  run_id: string;
  workspace: string;
  stream: "stdout" | "stderr" | string;
  chunk: string;
}

export interface ScriptExitEvent {
  run_id: string;
  workspace: string;
  exit_code: number | null;
  success: boolean;
  stopped_by_user: boolean;
}

export type ScriptRunStatus = "running" | "success" | "failed" | "stopped";

export interface ScriptLogLine {
  id: number;
  stream: "stdout" | "stderr" | "system";
  text: string;
  /** `text` with ANSI escapes removed; cached when the line is created. */
  plain?: string;
}

export interface ScriptRunRecord {
  run_id: string;
  /** 所属工作区；用于把运行实例限定在它真正归属的工作区内。 */
  workspace: string;
  workdir: string;
  script: ScriptItem;
  status: ScriptRunStatus;
  exit_code: number | null;
  started_at: number;
  ended_at?: number;
  lines: ScriptLogLine[];
  partial_line: string;
}

/** ================= 自动更新（tauri-plugin-updater） ================= */

/** 检查到的更新元数据（对应后端 `update::UpdateInfo`）。 */
export interface UpdateInfo {
  current_version: string;
  version: string;
  date: string | null;
  body: string | null;
}

/** 下载进度事件（对应后端 `update::UpdateProgress`，判别式联合）。 */
export type UpdateProgress =
  | { event: "Started"; data: { contentLength: number | null } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };
