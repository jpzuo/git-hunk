/** 与 Rust 侧提交历史模型对应的前端类型。 */

import type { ChangedFile, FileStatus, Hunk } from "./types";

export type RefKind = "local_branch" | "remote_branch" | "tag" | "head";

export interface CommitRef {
  kind: RefKind;
  name: string;
  is_head: boolean;
}

export interface HistoryCommit {
  oid: string;
  short_oid: string;
  summary: string;
  author_name: string;
  author_email: string;
  timestamp: number;
  parents: string[];
  refs: CommitRef[];
  is_head: boolean;
}

export interface CommitPage {
  commits: HistoryCommit[];
  has_more: boolean;
}

export interface FileHistoryEntry { commit: HistoryCommit; path: string }
export interface FileHistoryPage { entries: FileHistoryEntry[]; has_more: boolean }
export interface FileBlameHunk {
  start_line: number;
  line_count: number;
  oid: string;
  author: string;
  email: string;
  timestamp: number;
  summary: string;
}

export interface AuthorStats {
  name: string;
  email: string;
  commits: number;
  additions: number;
  deletions: number;
  line_commits_done: number;
  line_commits_total: number;
}

export interface CommitStatisticsProgress {
  request_id: string;
  sequence: number;
  state: "scanning" | "lines" | "complete" | "failed" | "cancelled";
  scanned: number;
  total: number | null;
  completed: number;
  rows: AuthorStats[];
  error: string | null;
}

export interface CommitDetail {
  oid: string;
  short_oid: string;
  message: string;
  summary: string;
  author_name: string;
  author_email: string;
  timestamp: number;
  parents: string[];
  files: ChangedFile[];
  file_count: number;
  additions: number;
  deletions: number;
}

export interface CommitTreeEntry {
  name: string;
  path: string;
  oid: string;
  kind: "tree" | "blob" | "gitlink";
  file_mode: number;
}

/**
 * 某提交中单个文件的「修改前 / 修改后」完整内容。
 *
 * `hunks` 用于定位变更区间，`old_content`/`new_content` 用于补齐未变更部分，
 * 两者共同支撑 VS Code 式全文对比。
 */
export interface FilePair {
  version_token?: string | null;
  path: string;
  old_path: string | null;
  status: FileStatus;
  old_content: string;
  new_content: string;
  old_exists: boolean;
  new_exists: boolean;
  binary: boolean;
  truncated: boolean;
  hunks: Hunk[];
  additions: number;
  deletions: number;
  conflict_blocks: ConflictBlock[];
  conflict_working_content: string | null;
}

export interface ConflictBlock {
  index: number;
  start_line: number;
  end_line: number;
  current_content: string;
  incoming_content: string;
  base_content: string | null;
}

/** Git index stages describing an unmerged path (see `git status --short`). */
export type ConflictKind =
  | "both_modified"
  | "both_added"
  | "deleted_by_us"
  | "deleted_by_them"
  | "added_by_us"
  | "added_by_them"
  | "both_deleted";

export interface ConflictMergeData {
  path: string;
  conflict_kind: ConflictKind;
  base_content: string | null;
  ours_content: string | null;
  theirs_content: string | null;
  ours_exists: boolean;
  theirs_exists: boolean;
  ours_bytes_base64: string | null;
  theirs_bytes_base64: string | null;
  initial_result: string | null;
  conflict_blocks: ConflictBlock[];
  worktree_exists: boolean;
  version_token: string;
  worktree_token: string;
  binary: boolean;
}

export interface ConflictMergeApply {
  path: string;
  version_token: string;
  worktree_token: string;
  result_content: string | null;
  result_bytes_base64: string | null;
  /**
   * 写入成功后是否立即暂存（把 index 的 stage 1/2/3 归并为 stage 0）。
   *
   * 缺省为 true：与 VS Code 的「Accept Current/Incoming」一致，解决完就该
   * 离开冲突状态，不需要用户再回面板手动暂存。
   */
  stage?: boolean;
}
