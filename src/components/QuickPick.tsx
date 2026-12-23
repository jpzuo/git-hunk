/**
 * 通用 QuickPick 选择器。
 *
 * VS Code 的所有「需要用户选一个值」的交互都走 QuickPick：单一列表、可输入过滤、
 * 键盘直达。这里把它抽出来，供远端选择、跳转文件、创建标签等流程共用，
 * 避免每个流程各写一套弹窗表单。
 */

import { useEffect, useMemo, useRef, useState } from "react";

export interface QuickPickItem {
  id: string;
  label: string;
  /** 第二行说明。 */
  detail?: string;
  /** 右侧灰色补充信息。 */
  description?: string;
  disabled?: boolean;
  /** 置灰原因，同时作为 title。 */
  disabledReason?: string;
}

interface Props {
  open: boolean;
  title?: string;
  placeholder?: string;
  items: QuickPickItem[];
  /** 选择回调负责完成请求并关闭选择器；onClose 仅用于取消。 */
  onSelect: (item: QuickPickItem) => void | Promise<void>;
  onClose: () => void;
  /** 关闭后把焦点还给打开前的元素。 */
  returnFocusTo?: HTMLElement | null;
  /** 允许在列表上直接输入新值并回车提交（用于创建标签、创建分支这类需要自由输入的场景）。 */
  allowFreeText?: boolean;
  /** 配合 `allowFreeText` 使用：提交用户输入的新值。 */
  onSubmit?: (value: string) => void | Promise<void>;
}

export function QuickPick({
  open,
  title,
  placeholder = "输入以筛选…",
  items,
  onSelect,
  onClose,
  returnFocusTo,
  allowFreeText = false,
  onSubmit,
}: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (open) return;
    if (returnFocusTo?.isConnected) returnFocusTo.focus();
  }, [open, returnFocusTo]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      `${item.label} ${item.detail ?? ""} ${item.description ?? ""}`
        .toLowerCase()
        .includes(needle),
    );
  }, [items, query]);

  useEffect(() => {
    setActive((value) => (value >= filtered.length ? 0 : value));
  }, [filtered.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  const canFreeText = Boolean(allowFreeText && onSubmit);

  const commit = async (item: QuickPickItem | undefined) => {
    if (!item || item.disabled) return;
    await onSelect(item);
  };

  /** 列表里没有可用项时，允许把输入原样当成新值提交。 */
  const commitFreeText = async () => {
    const value = query.trim();
    if (!value || !canFreeText) return false;
    await onSubmit!(value);
    return true;
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-start justify-center bg-vsc-backdrop pt-[48px]"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title ?? "选择"}
        className="flex w-[620px] max-w-[92vw] flex-col overflow-hidden rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated shadow-vsc-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {title && (
          <div className="px-4 pb-1 pt-3 text-[11px] uppercase tracking-wider text-vsc-fg-muted">
            {title}
          </div>
        )}
        <div className="px-3 pb-2 pt-1">
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((value) => (filtered.length ? (value + 1) % filtered.length : 0));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((value) =>
                  filtered.length ? (value - 1 + filtered.length) % filtered.length : 0,
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                const typed = query.trim();
                if (canFreeText && typed) {
                  // 自由输入优先：输入的名字与现有项完全一致才选择现有项，否则按输入的新值提交。
                  const exact = filtered.find(item => !item.disabled && (item.label === typed || item.id === typed));
                  if (exact) { void commit(exact); return; }
                  void commitFreeText();
                  return;
                }
                const picked = filtered[active];
                void commit(picked);
              }
            }}
            placeholder={placeholder}
            spellCheck={false}
            className="w-full rounded-lg border border-transparent bg-vsc-editor px-3 py-2 text-[13px] text-vsc-fg outline-none transition-colors placeholder-vsc-fg-dim focus:border-vsc-focus"
          />
        </div>
        <div className="max-h-[320px] overflow-y-auto p-1.5" ref={listRef}>
          {canFreeText && query.trim() && !filtered.some(item => !item.disabled && (item.label === query.trim() || item.id === query.trim())) && (
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg border-none bg-vsc-fg-bright/5 px-3 py-2 text-left text-[12.5px] text-vsc-fg transition-colors hover:bg-vsc-hover"
              onClick={() => void commitFreeText()}
            >
              使用「{query.trim()}」
            </button>
          )}
          {filtered.length === 0 && (
            <div className="py-5 text-center text-[12px] text-vsc-fg-dim">
              {canFreeText && query.trim() ? (
                <button
                  type="button"
                  className="cursor-pointer rounded-lg border-0 bg-vsc-fg-bright/5 px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover"
                  onClick={() => void commitFreeText()}
                >
                  使用「{query.trim()}」并回车确认
                </button>
              ) : (
                "没有匹配项"
              )}
            </div>
          )}
          {filtered.map((item, index) => (
            <button
              key={item.id}
              type="button"
              data-index={index}
              disabled={item.disabled}
              title={item.disabledReason}
              onMouseEnter={() => setActive(index)}
              onClick={() => void commit(item)}
              className={`flex w-full items-center justify-between gap-3 rounded-lg border-none px-3 py-2 text-left text-[12.5px] transition-colors ${
                index === active ? "bg-vsc-selection text-vsc-fg-bright" : "bg-transparent text-vsc-fg hover:bg-vsc-hover"
              } ${item.disabled ? "cursor-default text-vsc-fg-dim" : "cursor-pointer"}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.label}</span>
                {(item.detail || item.disabledReason) && (
                  <span className="mt-0.5 block truncate text-[11px] opacity-80">
                    {item.disabledReason ?? item.detail}
                  </span>
                )}
              </span>
              {item.description && (
                <span className="shrink-0 text-[11px] text-vsc-fg-dim">{item.description}</span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
