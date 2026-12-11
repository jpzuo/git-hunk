/**
 * 查找操作：双 Shift / Ctrl+Shift+P 唤起，直接输入、键盘导航。
 * - 兼容旧的 `>`、`?` 帮助、`:` 文件内查找前缀；
 * - 命中分层由 `matchCommands` 决定，精确 ID/别名永远排第一；
 * - 空查询按最近使用排序，并隐藏不可用命令以减少噪音；
 * - 有查询时保留不可用命令并给出原因（这是本项目的行动指引，不是噪音）。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Terminal, ChevronRight } from "lucide-react";
import { isCancelledAction } from "../utils/actionErrors";
import { requestFind } from "../utils/findBridge";
import {
  matchCommands,
  getCommandDisabledReason,
  type CommandContext,
  type CommandMatch,
  type CommandRegistry,
} from "../commands/registry";

interface Props {
  open: boolean;
  registry: CommandRegistry;
  ctx: CommandContext;
  onClose: () => void;
  onError: (message: string) => void;
  onInspectCommand?: (id: string) => void;
}

const PREFIX_HELP: { prefix: string; meaning: string }[] = [
  { prefix: ">", meaning: "执行命令（默认模式）" },
  { prefix: ":", meaning: "在当前文件/对比中查找" },
  { prefix: "?", meaning: "显示这份帮助" },
];

function modeOf(value: string): "command" | "find" | "help" {
  const head = value[0];
  if (head === "?") return "help";
  if (head === ":") return "find";
  return "command";
}

export function CommandPalette({ open, registry, ctx, onClose, onError, onInspectCommand }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [showDisabled, setShowDisabled] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const mode = modeOf(query);

  const matches = useMemo(
    () => (open && mode === "command" ? matchCommands(registry.all(), query, ctx) : []),
    [registry, query, ctx, open, mode],
  );

  // 空查询时隐藏不可用命令；一旦开始输入就全部展示，因为置灰原因本身是行动指引。
  const visible = useMemo(() => {
    if (mode !== "command") return [];
    const typed = query.replace(/^>/, "").trim().length > 0;
    if (showDisabled || typed) return matches;
    const enabled = matches.filter((item) => !item.disabledReason);
    return enabled.length ? enabled : matches;
  }, [matches, mode, query, showDisabled]);

  const disabledCount = useMemo(
    () => matches.filter((item) => item.disabledReason).length,
    [matches],
  );

  const activeId = visible[active]?.command.id;
  useEffect(() => {
    if (open && activeId) onInspectCommand?.(activeId);
  }, [open, activeId, onInspectCommand]);

  useEffect(() => {
    if (!open) {
      previousFocus.current?.isConnected && previousFocus.current.focus();
      return;
    }
    previousFocus.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActive(0);
    setShowDisabled(false);
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setActive((value) => (value >= visible.length ? 0 : value));
  }, [visible.length]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  const run = async (match: CommandMatch | undefined) => {
    if (!match) return;
    const reason = getCommandDisabledReason(match.command, ctx);
    if (reason) return;
    onClose();
    try {
      await registry.execute(match.command.id, ctx);
    } catch (error) {
      if (isCancelledAction(error)) return;
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const submit = () => {
    if (mode === "find") {
      const text = query.slice(1).trim();
      onClose();
      requestFind(text || undefined);
      return;
    }
    if (mode === "help") return;
    void run(visible[active]);
  };

  const move = (delta: number) => {
    setActive((value) => {
      if (!visible.length) return 0;
      return (value + delta + visible.length) % visible.length;
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[12vh]"
      onMouseDown={onClose}
    >
      <div
        className="flex w-[680px] max-w-[92vw] flex-col overflow-hidden rounded-lg border border-[#4b4d50] bg-[#2b2d30] shadow-[0_12px_36px_rgba(0,0,0,0.55)]"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
      >
        <div className="flex items-center gap-2 border-b border-[#43454a] px-4 py-2 text-[12px] text-[#dfe1e5]"><Terminal size={14} /><span className="font-medium">查找操作</span><span className="ml-auto text-[11px] text-[#9da0a8]">双 Shift · Ctrl+Shift+P</span></div>
        <div className="relative border-b border-[#43454a] p-2">
          <Search size={16} className="pointer-events-none absolute left-5 top-5 text-[#9da0a8]" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={visible.length > 0}
            aria-controls="command-palette-list"
            aria-activedescendant={activeId ? `command-option-${activeId}` : undefined}
            aria-autocomplete="list"
            className="w-full rounded border border-[#43454a] bg-[#1e1f22] py-2 pl-9 pr-3 text-[14px] text-[#dfe1e5] outline-none placeholder-[#868a93] focus:border-[#6b8ac5]"
            placeholder="搜索操作，例如：合并分支、拉取、提交…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) {
                event.preventDefault();
                move(1);
              } else if (event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)) {
                event.preventDefault();
                move(-1);
              } else if (event.key === "PageDown") {
                event.preventDefault();
                setActive((value) => Math.min(visible.length - 1, value + 10));
              } else if (event.key === "PageUp") {
                event.preventDefault();
                setActive((value) => Math.max(0, value - 10));
              } else if (event.key === "Home") {
                event.preventDefault();
                setActive(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setActive(Math.max(0, visible.length - 1));
              } else if (event.key === "Enter" && event.shiftKey && mode === "command") {
                event.preventDefault();
                setShowDisabled((value) => !value);
              } else if (event.key === "Enter") {
                event.preventDefault();
                submit();
              }
            }}
            spellCheck={false}
          />
        </div>

        {mode === "help" ? (
          <div className="px-4 py-3 text-[12px] text-[#cccccc]">
            <div className="mb-2 font-medium text-[#e0e0e0]">前缀用法</div>
            <ul className="flex flex-col gap-1.5">
              {PREFIX_HELP.map((item) => (
                <li key={item.prefix} className="flex gap-3">
                  <kbd className="w-6 shrink-0 rounded-[3px] border border-[#3c3c3c] bg-[#181818] px-1 text-center font-mono">
                    {item.prefix}
                  </kbd>
                  <span className="text-[#9d9d9d]">{item.meaning}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 text-[11px] text-[#868686]">
              Enter 执行 · ↑↓ / Tab 移动 · Shift+Enter 切换不可用命令 · Esc 关闭
            </div>
          </div>
        ) : (
          <>
            <div
              className="max-h-[420px] overflow-y-auto py-1"
              ref={listRef}
              id="command-palette-list"
              role="listbox"
              aria-label="命令列表"
            >
              {mode === "find" && (
                <div className="px-3 py-2 text-[12px] text-[#9d9d9d]">
                  按 Enter 在当前文件或对比中查找「{query.slice(1).trim() || "…"}」
                </div>
              )}
              {mode === "command" && visible.length === 0 && (
                <div className="py-6 text-center text-[12px] text-[#868686]">没有匹配的命令</div>
              )}
              {mode === "command" &&
                visible.map((match, index) => {
                  const detail =
                    typeof match.command.detail === "function"
                      ? match.command.detail(ctx)
                      : match.command.detail;
                  return (
                    <button
                      key={match.command.id}
                      id={`command-option-${match.command.id}`}
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      data-index={index}
                      disabled={!!match.disabledReason}
                      aria-disabled={!!match.disabledReason}
                      title={match.disabledReason}
                      className={`flex w-full items-center justify-between gap-3 border-none px-3 py-1.5 text-left text-[12.5px] transition-colors ${
                        index === active
                          ? "bg-[#2e436e] text-[#dfe1e5]"
                          : "bg-transparent text-[#dfe1e5] hover:bg-[#393b40]"
                      } ${match.disabledReason ? "cursor-default text-[#868686]" : "cursor-pointer"}`}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => void run(match)}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{match.command.title.match(/[（(]([^()（）]*[一-龥][^()（）]*)[)）]$/)?.[1] ?? match.command.title}</span>
                        {(match.disabledReason || detail) && (
                          <span className="mt-0.5 block truncate text-[11px] opacity-85">
                            {match.disabledReason ?? detail}
                          </span>
                        )}
                      </span>
                      <span className="ml-3 flex shrink-0 items-center gap-2">
                        {index === active && !match.disabledReason && <ChevronRight size={13} className="text-[#9da0a8]" />}
                        {match.command.keybindingHint && (
                          <kbd className="rounded-[3px] border border-[#3c3c3c] bg-[#181818] px-1.5 py-0.5 font-mono text-[10.5px] text-[#cccccc]">
                            {match.command.keybindingHint}
                          </kbd>
                        )}
                        <span
                          className={`text-[11px] ${index === active ? "text-[#cccccc]" : "text-[#868686]"}`}
                        >
                          {match.command.category}
                        </span>
                      </span>
                    </button>
                  );
                })}
            </div>
            {mode === "command" && (
              <div className="flex items-center justify-between border-t border-[#2b2b2b] px-3 py-1 text-[11px] text-[#868686]">
                <span>
                  ↑↓ 选择 · Enter 执行 · Esc 关闭 · {visible.length} 个结果
                  {disabledCount > 0 && ` · ${disabledCount} 个不可用`}
                </span>
                <button
                  type="button"
                  className="cursor-pointer rounded-[2px] border border-transparent px-1.5 py-0.5 text-[11px] text-[#4daafc] hover:border-[#454545] hover:bg-[#2a2d2e]"
                  onClick={() => setShowDisabled((value) => !value)}
                >
                  {showDisabled ? "隐藏不可用命令" : "显示不可用命令"} (Shift+Enter)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
