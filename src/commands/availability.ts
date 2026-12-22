import type { CommandContext } from "./registry";
import { fileCommandAvailability, fileCommandIds } from "./fileActions";

/** 需要新鲜仓库状态的动作；导航和刷新始终可用。 */
export const gitStateCommands = new Set([
  ...fileCommandIds,
  "git.createWorktree",
  "git.mergeBranch", "git.mergeBranchQuick",
  "git.publishBranch", "git.continueOperation", "git.abortOperation",
  "git.commit", "git.commitAmend", "git.commitAll", "git.commitAllAmend", "git.undoCommit",
  "git.stageAll", "git.stageAllTracked", "git.stageAllUntracked", "git.unstageAll",
  "git.cleanAll", "git.cleanUntracked", "git.mergeAbort", "git.rebaseAbort", "git.cherryPickAbort",
  "git.pull", "git.pullRebase", "git.pullFastForward", "git.sync", "git.push", "git.pushForce", "git.pushTags",
  "git.fetch", "git.fetchPrune", "git.fetchAll",
  "git.stash", "git.stashIncludeUntracked", "git.stashKeepIndex",
  "git.stashPop", "git.stashApplyLatest", "git.stashApply", "git.stashDrop", "git.stashBranch",
  "git.stashDropAll", "git.createTag", "git.createTagQuick", "git.pushTag",
]);
const supportedOperations = new Set(["merge", "rebase", "cherry_pick", "revert"]);
const stashRestore = new Set([
  "git.stashPop", "git.stashApplyLatest", "git.stashApply", "git.stashDrop", "git.stashBranch",
]);
const stashSave = new Set(["git.stash", "git.stashIncludeUntracked", "git.stashKeepIndex"]);

export function gitCommandAvailability(id: string, ctx: CommandContext): string | undefined {
  if (!ctx.repoPath) return "请先打开 Git 仓库";
  if (id === "git.cancelOperation") {
    return ctx.operationRunning ? undefined : "当前没有正在执行的 Git 任务";
  }
  if (!ctx.status) return "正在读取仓库状态，请稍后重试";
  if (id === "git.openDiff") return ctx.hasChanges ? undefined : "当前没有文件变更";
  if (id === "git.pullAdvanced" || id === "git.pushAdvanced") {
    if (!ctx.openRemoteWorkflow) return "当前无法打开远程操作表单";
    if (ctx.status.detached) return "请先切换到本地分支";
    if (ctx.status.has_head === false) return "仓库尚无提交，请先创建第一个提交";
    if (ctx.status.operation) return "请先完成或中止当前 Git 操作";
    return undefined;
  }
  if (!gitStateCommands.has(id)) return undefined;
  if (ctx.operationRunning) return "Git 任务正在执行，请等待完成或取消任务";
  const status = ctx.status;
  if (!status) return "正在读取仓库状态，请稍后重试";
  if (fileCommandIds.has(id)) return fileCommandAvailability(id, ctx);
  const operation = status.operation;
  const conflicts = [...status.staged, ...status.unstaged].some(file => file.status === "conflicted");
  const tracked = status.staged.length + status.unstaged.length;
  const changes = tracked + status.untracked.length;
  const requireHead = () => status.has_head === false ? "仓库尚无提交，请先创建第一个提交" : undefined;

  if (id === "git.mergeBranch" || id === "git.mergeBranchQuick") {
    if (id === "git.mergeBranch" && !ctx.openMergeBranchDialog) return "当前无法打开合并分支表单";
    if (id === "git.mergeBranchQuick" && !ctx.requestPick) return "当前无法打开分支选择器";
    if (status.detached) return "请先切换到本地分支";
    if (operation || conflicts) return "请先解决冲突并完成或中止当前 Git 操作";
    if (tracked) return "请先提交或自行 Stash 已跟踪文件的更改";
    return requireHead();
  }

  if (id === "git.createWorktree") {
    if (!ctx.openCreateWorktreeDialog) return "当前无法打开创建工作树表单";
    if (operation || conflicts) return "请先解决冲突并完成或中止当前 Git 操作";
    return requireHead();
  }

  if (id === "git.continueOperation" || id === "git.abortOperation") {
    if (!operation || !supportedOperations.has(operation)) return "当前没有可以继续或中止的 Git 操作";
    if (id === "git.continueOperation" && conflicts) return "请先解决并暂存所有冲突文件";
    return;
  }
  const abortOperation = { "git.mergeAbort": "merge", "git.rebaseAbort": "rebase", "git.cherryPickAbort": "cherry_pick" }[id];
  if (abortOperation) return operation === abortOperation ? undefined : "当前 Git 操作与此中止命令不匹配";

  if (id === "git.commit" || id === "git.commitAll") {
    if (conflicts) return "请先解决并暂存所有冲突文件";
    if (operation && operation !== "merge") return "当前 Git 操作尚未完成，请使用继续或中止操作";
    // 合并提交允许暂存区无差异；主提交入口在面板内可选「全部更改」，所以有任何变更即可进入。
    if (operation !== "merge") {
      if (id === "git.commit") {
        if (!changes) return "暂存区为空，请先暂存更改，或改选「全部更改」";
      } else if (!changes) {
        return "当前没有可提交的更改";
      }
    }
  }
  if (["git.commitAmend", "git.commitAllAmend", "git.undoCommit"].includes(id)) {
    if (operation) return "请先完成或中止当前 Git 操作";
    if (conflicts) return "请先解决并暂存所有冲突文件";
    return requireHead();
  }
  if (id === "git.stageAll" && !status.unstaged.length && !status.untracked.length) return "没有待暂存的更改";
  if (id === "git.stageAllTracked" && !status.unstaged.length) return "没有待暂存的已跟踪文件更改";
  if (id === "git.stageAllUntracked" && !status.untracked.length) return "没有未跟踪文件";
  if (id === "git.unstageAll" && !status.staged.length) return "暂存区为空";
  if (id === "git.cleanAll" && !changes) return "当前没有文件变更";
  if (id === "git.cleanUntracked" && !status.untracked.length) return "没有未跟踪文件";

  if (stashSave.has(id) || stashRestore.has(id)) {
    if (conflicts) return "请先解决并暂存所有冲突文件";
    if (operation) return "请先完成或中止当前 Git 操作";
    if (stashSave.has(id)) {
      if (requireHead()) return requireHead();
      if (id === "git.stashIncludeUntracked") {
        // “储藏工作区”只处理未暂存内容并保留暂存区；只有未跟踪文件时也应允许执行。
        if (!status.unstaged.length && !status.untracked.length) return "没有可储藏的未暂存更改";
      } else if (id === "git.stashKeepIndex") {
        // --keep-index 至少要有一条未暂存的已跟踪更改，否则不会产生实际效果。
        if (!status.unstaged.length) return "没有可储藏的未暂存更改";
      } else if (!changes) {
        return "没有可储藏的文件更改";
      }
    }
  }
  if (stashRestore.has(id) || id === "git.stashDropAll") {
    if (ctx.stashCount == null) return "正在读取 Stash 列表，请稍后重试";
    if (!ctx.stashCount) return "当前没有 Stash 储藏记录";
    if (stashRestore.has(id) && ["git.stashApply", "git.stashDrop", "git.stashBranch"].includes(id) && !ctx.requestPick) {
      return "当前无法打开储藏选择器";
    }
  }
  if (["git.publishBranch", "git.sync", "git.push", "git.pushForce", "git.pull", "git.pullRebase", "git.pullFastForward"].includes(id)) {
    if (status.detached) return "当前处于 detached HEAD，请先切换或创建分支";
    if (requireHead()) return requireHead();
    if (conflicts) return "请先解决并暂存所有冲突文件";
    if (operation) return "请先完成或中止当前 Git 操作";
    if ((id.startsWith("git.pull") || id === "git.sync") && tracked) return "请先提交或自行 Stash 已跟踪文件的更改";
    if (!remoteActionAvailable(id, ctx)) return "当前无法执行远程操作";
  }
  if (id === "git.createTag" || id === "git.createTagQuick") {
    if (id === "git.createTagQuick" && !ctx.requestPick) return "当前无法打开输入框";
    return requireHead();
  }
  if (id === "git.pushTag") {
    if (status.detached) return "当前处于 detached HEAD，请先切换或创建分支";
    if (!ctx.requestPick) return "当前无法打开标签选择器";
    return requireHead();
  }
  if (id === "git.fetch" || id === "git.fetchPrune" || id === "git.fetchAll") {
    if (operation) return "请先完成或中止当前 Git 操作";
    if (!ctx.fetchChanges) return "当前无法执行抓取";
    return undefined;
  }
}

/** 远程动作是否已由 App 注入；缺失说明当前上下文无法真正执行该命令。 */
function remoteActionAvailable(id: string, ctx: CommandContext): boolean {
  switch (id) {
    case "git.publishBranch":
      return Boolean(ctx.publishBranch);
    case "git.sync":
      return Boolean(ctx.syncChanges);
    case "git.push":
      return Boolean(ctx.pushChanges);
    case "git.pushForce":
      return Boolean(ctx.pushForce);
    default:
      return Boolean(ctx.pullChanges);
  }
}
