/**
 * 外部路径的读取授权（自研实现，不依赖 fs 插件的 JS scope API）。
 *
 * 拖放事件里的路径不会像对话框那样被 Tauri 自动加入作用域，因此由后端在
 * “本次会话”内记住用户已经通过拖放/对话框明确选择过的路径，
 * 用来读取它们完成复制；导入结束后立即收回，避免长期暴露任意磁盘路径。
 *
 * 真正的复制/移动/删除仍全部走自研的 `repo_fs_*` 命令，
 * 这里只维护“哪些外部路径允许被读取”。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";

/** 一次拖放最多处理的路径数（与后端上限一致）。 */
export const MAX_EXTERNAL_PATHS = 100;

const granted = new Set<string>();

/** 授权一批外部路径；返回后端实际接受的数量与失败原因。 */
export async function allowExternal(paths: string[]): Promise<{ accepted: string[]; errors: string[] }> {
  const unique = [...new Set(paths)].slice(0, MAX_EXTERNAL_PATHS);
  if (!isTauri() || unique.length === 0) return { accepted: unique, errors: [] };
  try {
    const errors = await invoke<string[]>("system_allow_external_paths", { paths: unique });
    const rejected = new Set(errors.map((message) => message.split(":")[0]));
    const accepted = unique.filter((path) => !rejected.has(path));
    for (const path of accepted) granted.add(path);
    return { accepted, errors };
  } catch (error) {
    return { accepted: [], errors: [String(error)] };
  }
}

/** 收回授权（在导入结束后调用，忽略失败）。 */
export async function revokeExternal(paths: string[]): Promise<void> {
  const targets = paths.filter((path) => granted.delete(path));
  if (!isTauri() || targets.length === 0) return;
  try {
    await invoke("system_revoke_external_paths", { paths: targets });
  } catch {
    /* 收回失败不影响主流程 */
  }
}
