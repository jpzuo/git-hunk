import { isTauri } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { createApi } from "../api";

/** 一次确认需要展示的信息：真实范围（文件/储藏/分支）与影响说明。 */
export interface ConfirmRequest {
  title: string;
  workspace?: string;
  message?: string;
  /** 具体受影响条目；面板确认页与系统确认框都会原样列出。 */
  paths?: string[];
  detail?: string;
  itemLabel?: string;
}

/**
 * 面板等容器可以注入自己的确认实现；缺省时退回系统确认框。
 * 返回 false 表示用户取消，调用方不得继续执行写操作。
 */
export type ConfirmHandler = (request: ConfirmRequest) => Promise<boolean>;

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

/**
 * 只有不可逆动作才在执行前追加一次确认（策略 C 档）。
 *
 * 撤销上次提交、中止 merge/rebase/cherry-pick、未推送的 amend 都是可逆或恢复性动作，
 * 直接执行并在结果里给出下一步，不再弹系统确认框。强推的确认由远端动作层负责，
 * 因为它必须先展示远端当前 OID；这里不重复拦截。
 */
const dangerousCommands = new Set([
  "git.cleanAll",
  "git.cleanUntracked",
  "git.stashDropAll",
]);

export function isDangerousCommand(id: string): boolean {
  return dangerousCommands.has(id);
}

/** 读取实时仓库状态，生成包含真实范围/数量的确认请求。 */
export async function buildCommandConfirmation(
  id: string,
  title: string,
  workspace: string,
): Promise<ConfirmRequest | null> {
  if (!dangerousCommands.has(id)) return null;
  const api = createApi(workspace);
  if (id === "git.stashDropAll") {
    const stashes = await api.stashes();
    return {
      title,
      workspace,
      paths: stashes.map((stash) => `${stash.name}: ${stash.message}`),
      detail: "将永久清空以上储藏记录。",
      itemLabel: "储藏记录",
    };
  }
  const status = await api.status();
  const files =
    id === "git.cleanUntracked"
      ? status.untracked
      : [...status.staged, ...status.unstaged, ...status.untracked];
  const paths = [...new Set(files.map((file) => file.path))];
  const detail =
    id === "git.cleanUntracked"
      ? "将删除以上未跟踪文件，无法从 Git 恢复。"
      : "将丢弃以上文件的全部修改并删除未跟踪文件；未跟踪文件无法从 Git 恢复。";
  return { title, workspace, paths, detail, itemLabel: "文件" };
}

export async function confirmGitCommand(
  id: string,
  title: string,
  workspace: string | null,
  handler?: ConfirmHandler,
) {
  if (!workspace || !dangerousCommands.has(id)) return true;
  const request = await buildCommandConfirmation(id, title, workspace);
  if (!request) return true;
  if (handler) return handler(request);
  return confirmGitAction(
    request.workspace ?? workspace,
    request.title,
    request.paths ?? [],
    request.detail ?? "此操作无法撤销。",
    request.itemLabel ?? "文件",
  );
}
