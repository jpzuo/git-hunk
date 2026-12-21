import { workspaceIdentity } from "./workspaceIdentity";

const counts = new Map<string, number>();
const repositories = new Map<string, string>();
const listeners = new Set<() => void>();
export const subscribeGitOperations = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function registerRepositoryIdentity(workspace: string, repository: string) {
  repositories.set(workspaceIdentity(workspace), workspaceIdentity(repository));
  listeners.forEach(listener => listener());
}
export function isGitOperationRunning(workspace: string | null): boolean {
  if (workspace === null) return false;
  const key = workspaceIdentity(workspace);
  const repository = repositories.get(key) ?? key;
  return [...counts].some(([path, count]) => count > 0 && (repositories.get(path) ?? path) === repository);
}

/** 跟踪所有入口的写请求，按仓库计数；并发请求结束后不会提前清除运行状态。 */
export function beginGitOperation(workspace: string): () => void {
  const key = workspaceIdentity(workspace);
  counts.set(key, (counts.get(key) ?? 0) + 1);
  listeners.forEach(listener => listener());
  return () => {
    const remaining = (counts.get(key) ?? 1) - 1;
    if (remaining) counts.set(key, remaining);
    else counts.delete(key);
    listeners.forEach(listener => listener());
  };
}

export const gitWriteCommands = new Set([
  "repo_pull_prepare", "repo_pull_apply", "repo_push_prepare", "repo_push_apply", "repo_push_check",
  "repo_merge_branch",
  "repo_worktree_create",
  "repo_commit", "repo_commit_plan", "repo_amend", "repo_undo_commit", "repo_sync",
  "repo_fetch", "repo_pull", "repo_push", "repo_publish_branch",
  "repo_stage_file", "repo_stage_paths", "repo_stage_hunk",
  "repo_unstage_file", "repo_unstage_paths", "repo_unstage_hunk", "repo_unstage_all",
  "repo_discard_file", "repo_discard_paths", "repo_discard_hunk", "repo_discard_all_changes", "repo_discard_all_unstaged",
  "repo_clean_untracked", "repo_clean_untracked_paths", "repo_add_to_gitignore",
  "repo_resolve_conflict", "repo_conflict_merge_apply", "repo_continue_operation",
  "repo_abort_operation", "repo_abort_merge", "repo_abort_rebase", "repo_abort_cherry_pick",
  "repo_branch_create", "repo_branch_checkout", "repo_branch_delete", "repo_branch_rename",
  "repo_stash_save", "repo_stash_pop", "repo_stash_apply", "repo_stash_drop", "repo_stash_clear", "repo_stash_branch",
  "repo_tag_create", "repo_tag_delete", "repo_tag_push", "repo_tag_push_all", "repo_tag_checkout",
  // 资源管理器的文件系统写操作同样会改动工作区，需要与 Git 写操作互斥。
  "repo_fs_create_file", "repo_fs_create_dir", "repo_fs_rename",
  "repo_fs_copy", "repo_fs_move", "repo_fs_import", "repo_fs_delete",
]);
