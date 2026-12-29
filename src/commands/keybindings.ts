/**
 * 快捷键单一事实源。
 *
 * 之前 `keybindingHint` 只是手写字符串，真实按键散落在 `App.tsx` 的 if 链里，
 * 两边随时可能不一致。这里把「命令 ↔ 按键」集中成一张表：
 * - `buildKeybindingHints()` 供命令面板展示；
 * - `useCommandKeybindings()` 负责全局分发。
 *
 * 少数快捷键由持有输入框/查找框的组件自己监听（`handledBy`），
 * 它们只参与展示、不参与全局分发，避免同一次按键被处理两次。
 */

import { useEffect, useRef } from "react";
import type { CommandContext, CommandRegistry } from "./registry";

export interface Keybinding {
  id: string;
  /** 加速键写法，例如 `ctrl+shift+e`。 */
  keys: string[];
  /** 由组件自身处理的快捷键：只展示，不全局分发。 */
  handledBy?: "editor" | "input";
}

export const keybindings: Keybinding[] = [
  { id: "file.save", keys: ["ctrl+s"] },
  { id: "file.saveAll", keys: ["ctrl+shift+s"] },
  { id: "git.checkout", keys: ["ctrl+b"] },
  { id: "git.revealInSideBar", keys: ["ctrl+shift+g"] },
  { id: "view.searchFiles", keys: ["ctrl+shift+f"] },
  { id: "view.findInFile", keys: ["ctrl+f"], handledBy: "editor" },
  { id: "git.commit", keys: ["ctrl+enter"], handledBy: "input" },
  { id: "workspace.open", keys: ["ctrl+o"] },
  { id: "workspace.next", keys: ["ctrl+tab"] },
  { id: "workspace.prev", keys: ["ctrl+shift+tab"] },
  { id: "view.zoomIn", keys: ["ctrl+="] },
  { id: "view.zoomOut", keys: ["ctrl+-"] },
  { id: "view.zoomReset", keys: ["ctrl+0"] },
  // 资源管理器搜索由全局分发；其余文件树按键由面板自身分发（仅当资源面板持有焦点时生效），
  // 后一类只登记用于展示与命令面板提示，避免与编辑器内的同名按键冲突。
  { id: "explorer.search", keys: ["ctrl+shift+e"] },
  { id: "explorer.rename", keys: ["f2"], handledBy: "input" },
  { id: "explorer.delete", keys: ["delete"], handledBy: "input" },
  { id: "explorer.deletePermanent", keys: ["shift+delete"], handledBy: "input" },
  { id: "explorer.copy", keys: ["ctrl+c"], handledBy: "input" },
  { id: "explorer.cut", keys: ["ctrl+x"], handledBy: "input" },
  { id: "explorer.paste", keys: ["ctrl+v"], handledBy: "input" },
];

const KEY_LABELS: Record<string, string> = {
  tab: "Tab",
  enter: "Enter",
  delete: "Delete",
  "=": "=",
  "+": "=",
  "-": "-",
  _: "-",
  "0": "0",
};

function normalizeKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower === "_") return "-";
  if (lower === "+") return "=";
  return lower;
}

/** `ctrl+shift+e` → `Ctrl+Shift+E`。 */
export function formatAccelerator(accelerator: string): string {
  const parts = accelerator.toLowerCase().split("+");
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).map((part) => {
    if (part === "ctrl" || part === "meta") return "Ctrl";
    if (part === "shift") return "Shift";
    if (part === "alt") return "Alt";
    return part;
  });
  const label = KEY_LABELS[key] ?? key.toUpperCase();
  return [...new Set(modifiers), label].join("+");
}

export function buildKeybindingHints(): Map<string, string> {
  const hints = new Map<string, string>();
  for (const binding of keybindings) {
    if (!binding.keys.length) continue;
    hints.set(binding.id, binding.keys.map(formatAccelerator).join(" / "));
  }
  return hints;
}

export function matchesAccelerator(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  accelerator: string,
): boolean {
  const parts = accelerator.toLowerCase().split("+");
  const key = parts[parts.length - 1];
  const wantsCtrl = parts.includes("ctrl") || parts.includes("meta");
  const wantsShift = parts.includes("shift");
  const wantsAlt = parts.includes("alt");
  const hasModifier = event.ctrlKey || event.metaKey;
  if (wantsCtrl !== hasModifier) return false;
  if (wantsShift !== event.shiftKey) return false;
  if (wantsAlt !== event.altKey) return false;
  return normalizeKey(event.key) === normalizeKey(key);
}

interface Options {
  onError?: (error: unknown) => void;
  /** 命令面板等浮层打开时暂停分发，避免同时触发背景命令。 */
  shouldHandle?: () => boolean;
  /** 不属于命令的 App 自有快捷键（例如标签页切换、工作区快进）。返回 true 表示已处理。 */
  extra?: (event: KeyboardEvent) => boolean;
}

/**
 * 全局快捷键分发。命令上下文通过 ref 读取，避免每次渲染都重新绑定监听。
 */
export function useCommandKeybindings(
  registry: CommandRegistry,
  ctx: CommandContext,
  options: Options = {},
): void {
  const latest = useRef({ registry, ctx, options });
  latest.current = { registry, ctx, options };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      // 编辑器等子组件已消费的按键（例如 CodeMirror 的 Alt+↑/↓ 移动行）不再重复触发全局命令。
      if (event.defaultPrevented) return;
      const { registry: currentRegistry, ctx: currentCtx, options: currentOptions } = latest.current;
      // 应用自有按键优先处理：它们可能在浮层打开时也应该生效（例如再次按下命令面板快捷键）。
      if (currentOptions.extra?.(event)) {
        event.preventDefault();
        return;
      }
      if (currentOptions.shouldHandle && !currentOptions.shouldHandle()) return;
      for (const binding of keybindings) {
        if (binding.handledBy) continue;
        if (!binding.keys.some((key) => matchesAccelerator(event, key))) continue;
        event.preventDefault();
        void Promise.resolve(currentRegistry.execute(binding.id, currentCtx)).catch(error => {
          currentOptions.onError?.(error);
        });
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
