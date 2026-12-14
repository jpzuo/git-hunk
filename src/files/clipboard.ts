/**
 * 应用内的"资源管理器剪贴板"。
 *
 * 系统剪贴板无法跨平台可靠地携带"真实文件"，VS Code 也只是在内存里记住
 * 已复制/已剪切的条目，因此这里保持一致：内存单例 + 订阅。
 * 同时把路径文本写进系统剪贴板，方便粘贴到外部工具。
 */

import { toSourceToken } from "./explorerActions";

export type FileClipboardMode = "copy" | "cut";

export interface FileClipboard {
  /** 复制（保留源）或剪切（粘贴后移走源）。 */
  mode: FileClipboardMode;
  /** 工作区相对路径列表。 */
  paths: string[];
}

let current: FileClipboard | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeFileClipboard(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `useSyncExternalStore` 用：同一次剪贴板状态返回同一引用。 */
export function getFileClipboard(): FileClipboard | null {
  return current;
}

export function setFileClipboard(mode: FileClipboardMode, paths: string[]) {
  if (paths.length === 0) return;
  current = { mode, paths: [...new Set(paths)] };
  void navigator.clipboard
    ?.writeText(current.paths.join("\n"))
    .catch(() => {});
  emit();
}

export function clearFileClipboard() {
  if (!current) return;
  current = null;
  emit();
}

/** 转换为后端约定的来源标识。 */
export function clipboardSources(clipboard: FileClipboard | null): string[] {
  return (clipboard?.paths ?? []).map(toSourceToken);
}
