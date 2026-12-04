import { isTauri } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { createApi } from "../api";

export async function confirmGitAction(
  workspace: string,
  title: string,
  paths: string[] = [],
  detail = "此操作可能无法撤销。",
  itemLabel = "文件",
) {
  const preview = paths.slice(0, 20).join("\n");
  const message = `${workspace}\n\n${preview}${paths.length > 20 ? `\n…共 ${paths.length} 个${itemLabel}` : ""}\n\n${detail}`;
  return isTauri()
    ? confirm(message, {
        title,
        kind: "warning",
        okLabel: "确认执行",
        cancelLabel: "取消",
      })
    : window.confirm(`${title}\n${message}`);
}

const dangerousCommands = new Set([
  "git.cleanAll",
  "git.cleanUntracked",
  "git.pushForce",
  "git.undoCommit",
  "git.mergeAbort",
  "git.rebaseAbort",
  "git.cherryPickAbort",
  "git.abortOperation",
  "git.commitAmend",
  "git.commitStagedAmend",
  "git.commitAllAmend",
  "git.stashDropAll",
]);

export async function confirmGitCommand(
  id: string,
  title: string,
  workspace: string | null,
) {
  if (!workspace || !dangerousCommands.has(id)) return true;
  const api = createApi(workspace);
  if (id === "git.stashDropAll") {
    const stashes = await api.stashes();
    return confirmGitAction(
      workspace,
      title,
      stashes.map((stash) => `${stash.name}: ${stash.message}`),
      "将永久清空以上储藏记录。",
      "储藏记录",
    );
  }
  const status = await api.status();
  const files =
    id === "git.cleanUntracked"
      ? status.untracked
      : [...status.staged, ...status.unstaged, ...status.untracked];
  const paths =
    id === "git.pushForce" ? [] : [...new Set(files.map((file) => file.path))];
  const detail =
    id === "git.pushForce"
      ? `将强制推送 ${status.branch ?? "HEAD"} 到 ${status.upstream ?? "远程分支"}，可能覆盖远程提交。`
      : id === "git.undoCommit"
        ? "将撤销最后一次提交，保留暂存区及工作区更改。"
        : id.toLowerCase().includes("amend")
          ? "将使用暂存内容和提交信息重写最后一次提交。"
          : id.toLowerCase().includes("abort")
            ? "将中止当前 Git 操作，当前冲突解决内容可能被覆盖。"
            : "请核对操作范围；清理的未跟踪文件无法从 Git 恢复。";
  return confirmGitAction(workspace, title, paths, detail);
}
