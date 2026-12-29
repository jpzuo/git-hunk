import { useMemo, useRef, useState } from "react";
import {
  Command,
  Compass,
  FileText,
  FolderTree,
  GitBranch,
  Info,
  Keyboard,
  Search,
  SearchX,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  countShortcutMatches,
  detectShortcutPlatform,
  filterShortcutGroups,
  getShortcutKeyGroups,
  shortcutCategories,
  shortcutGroups,
  shortcutPlatformLabel,
  totalShortcutCount,
  type ShortcutCategoryFilter,
  type ShortcutCategoryId,
  type ShortcutPlatform,
} from "../commands/shortcutCatalog";

const CATEGORY_ICONS: Record<ShortcutCategoryId, LucideIcon> = {
  general: Compass,
  files: FileText,
  explorer: FolderTree,
  git: GitBranch,
  panels: Command,
};

const CLEAR_BUTTON_CLASS =
  "rounded-lg border border-vsc-border bg-vsc-elevated px-3 py-1.5 text-[11.5px] text-vsc-fg transition-colors hover:bg-vsc-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus";

interface Props {
  /** 测试或嵌入场景可显式指定键位平台；默认按运行环境自动识别。 */
  platform?: ShortcutPlatform;
}

function ShortcutKeycaps({ groups }: { groups: string[][] }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 pt-0.5">
      {groups.map((keys, groupIndex) => (
        <span key={groupIndex} className="inline-flex items-center gap-1">
          {groupIndex > 0 && <span className="px-0.5 text-[10px] text-vsc-fg-dim">或</span>}
          <span className="inline-flex items-center gap-1">
            {keys.map((token, tokenIndex) => (
              <span key={tokenIndex} className="inline-flex items-center">
                {tokenIndex > 0 && <span className="sr-only">+</span>}
                <kbd className="shortcut-key">{token}</kbd>
              </span>
            ))}
          </span>
        </span>
      ))}
    </div>
  );
}

export function ShortcutsSettingsPanel({ platform }: Props) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ShortcutCategoryFilter>("all");
  const inputRef = useRef<HTMLInputElement>(null);
  const resolvedPlatform = useMemo(() => platform ?? detectShortcutPlatform(), [platform]);
  const trimmedQuery = query.trim();

  const visibleGroups = useMemo(
    () => filterShortcutGroups(shortcutGroups, query, category, resolvedPlatform),
    [category, query, resolvedPlatform],
  );
  const counts = useMemo(
    () => countShortcutMatches(shortcutGroups, query, resolvedPlatform),
    [query, resolvedPlatform],
  );
  const visibleCount = visibleGroups.reduce((total, group) => total + group.items.length, 0);
  const hasFilters = trimmedQuery.length > 0 || category !== "all";
  const selectedCategoryLabel = shortcutCategories.find((item) => item.id === category)?.label;
  const exampleAccelerator = resolvedPlatform === "macos" ? "Cmd+Shift+P" : "Ctrl+Shift+P";
  const hasMatchesOutsideCategory = category !== "all" && counts.all > 0;

  const clearQuery = () => {
    setQuery("");
    inputRef.current?.focus();
  };

  const resetFilters = () => {
    setQuery("");
    setCategory("all");
    inputRef.current?.focus();
  };

  const platformNote =
    resolvedPlatform === "macos"
      ? "本页按 macOS 显示 Cmd / Option；工作区切换保留 Ctrl+Tab，标签关闭与资源管理器复制 / 剪切 / 粘贴 / 全选保留 Ctrl 键（系统默认菜单占用 Cmd 组合）。F2 / F3 / F7 / Home / End / PageUp / PageDown / Delete 在笔记本键盘上可能需配合 Fn。编辑器内常规编辑沿用 CodeMirror 默认键位。弹窗或系统设置打开时，应用级快捷键会暂停。"
      : "Windows / Linux 键位；macOS 上对应的 Ctrl / Alt 键显示为 Cmd / Option。编辑器内常规编辑沿用 CodeMirror 默认键位。弹窗或系统设置打开时，应用级快捷键会暂停。";
  const statusMessage =
    visibleGroups.length === 0
      ? category !== "all"
        ? `当前分类「${selectedCategoryLabel ?? ""}」中没有匹配的快捷键`
        : "没有找到匹配的快捷键"
      : hasFilters
        ? `显示 ${visibleCount} / ${totalShortcutCount} 条快捷键`
        : `共 ${totalShortcutCount} 条快捷键，分为 ${shortcutGroups.length} 个分类`;
  const emptyDescription = hasMatchesOutsideCategory
    ? `当前分类「${selectedCategoryLabel ?? ""}」中没有与“${trimmedQuery}”匹配的条目，可到全部快捷键中查找。`
    : trimmedQuery
      ? `没有与“${trimmedQuery}”匹配的功能或按键，试试更短的关键词。`
      : "当前分类暂无可展示的快捷键。";

  return (
    <section aria-labelledby="shortcuts-settings-title" className="mx-auto flex h-full min-h-0 w-full max-w-[720px] flex-col">
      <header className="mb-3 shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 id="shortcuts-settings-title" className="m-0 text-[13px] font-semibold text-vsc-fg-bright">快捷键</h3>
            <p className="mb-0 mt-1 max-w-[560px] text-[11px] leading-relaxed text-vsc-fg-muted">
              按作用范围集中查看当前版本可用的键盘快捷键；输入功能名称或按键组合即可快速筛选。
            </p>
          </div>
          <span
            data-testid="shortcut-platform-badge"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-vsc-border bg-vsc-inset px-2.5 py-1 text-[10.5px] text-vsc-fg-muted"
            title={
              resolvedPlatform === "macos"
                ? "Cmd / Option 按 macOS 适配；Ctrl+Tab、Ctrl+W 与资源管理器 Ctrl+C/X/V/A 保留 Ctrl 键（系统默认菜单与 Cmd+Tab 占用）"
                : "按键标签会自动适配当前操作系统"
            }
          >
            <Keyboard size={12} className="text-vsc-accent-fg" />
            {shortcutPlatformLabel(resolvedPlatform)} · {totalShortcutCount} 项
          </span>
        </div>
      </header>

      <div className="mb-2 flex shrink-0 flex-col gap-2">
        <div className="relative">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-vsc-fg-dim" />
          <input
            ref={inputRef}
            type="text"
            role="searchbox"
            aria-label="搜索快捷键"
            aria-controls="shortcut-list"
            placeholder={`搜索功能或按键，例如「保存」「${exampleAccelerator}」…`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="h-[32px] w-full rounded-lg border border-vsc-border bg-vsc-input pl-8 pr-8 text-[12px] text-vsc-fg outline-none transition-colors placeholder:text-vsc-fg-dim focus:border-vsc-accent"
          />
          {query && (
            <button
              type="button"
              aria-label="清除快捷键搜索"
              title="清除搜索"
              className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md border-0 bg-transparent text-vsc-fg-muted transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus"
              onClick={clearQuery}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div role="group" aria-label="按分类筛选快捷键" className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={category === "all"}
            className={`inline-flex h-[26px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus ${
              category === "all"
                ? "border-vsc-border-strong bg-vsc-selection text-vsc-fg-bright"
                : "border-vsc-border bg-vsc-inset text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
            }`}
            onClick={() => setCategory("all")}
          >
            <span>全部</span>
            <span className={`text-[10px] tabular-nums ${category === "all" ? "text-vsc-fg-muted" : "text-vsc-fg-dim"}`}>{counts.all}</span>
          </button>
          {shortcutCategories.map((item) => {
            const Icon = CATEGORY_ICONS[item.id];
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                className={`inline-flex h-[26px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus ${
                  active
                    ? "border-vsc-border-strong bg-vsc-selection text-vsc-fg-bright"
                    : "border-vsc-border bg-vsc-inset text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
                }`}
                onClick={() => setCategory(item.id)}
              >
                <Icon size={12} className={active ? "shrink-0 text-vsc-accent-fg" : "shrink-0 text-vsc-fg-dim"} />
                <span>{item.label}</span>
                <span className={`text-[10px] tabular-nums ${active ? "text-vsc-fg-muted" : "text-vsc-fg-dim"}`}>{counts[item.id]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div id="shortcut-list" className="min-h-0 flex-1 overflow-y-auto pr-1" data-testid="shortcut-list">
        <div role="status" aria-live="polite" className="sr-only">
          {statusMessage}
        </div>
        {visibleGroups.length > 0 ? (
          <>
            <div className="mb-1.5 flex items-center justify-between gap-3 text-[10.5px] text-vsc-fg-dim">
              <span>
                {hasFilters ? `显示 ${visibleCount} / ${totalShortcutCount} 条` : `共 ${totalShortcutCount} 条快捷键 · ${shortcutGroups.length} 个分类`}
              </span>
              {hasFilters && (
                <button
                  type="button"
                  className="rounded-md border-0 bg-transparent px-1 py-0.5 text-[10.5px] text-vsc-fg-muted transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus"
                  onClick={resetFilters}
                >
                  清空筛选
                </button>
              )}
            </div>

            {visibleGroups.map((group) => {
              const HeadingIcon = CATEGORY_ICONS[group.id];
              const headingId = `shortcuts-group-${group.id}`;
              return (
                <section
                  key={group.id}
                  aria-labelledby={headingId}
                  data-shortcut-category={group.id}
                  className="mb-4 last:mb-2"
                >
                  <div className="sticky top-0 z-10 flex items-center gap-2 bg-vsc-panel py-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-vsc-accent-soft text-vsc-accent-fg">
                      <HeadingIcon size={12} />
                    </span>
                    <h4 id={headingId} className="m-0 shrink-0 text-[12px] font-semibold text-vsc-fg-bright">
                      {group.label}
                    </h4>
                    <span className="shrink-0 rounded-full bg-vsc-inset px-1.5 py-px text-[10px] tabular-nums text-vsc-fg-dim">
                      {group.items.length}
                    </span>
                    <span className="ml-auto hidden min-w-0 truncate pl-2 text-[10.5px] text-vsc-fg-dim sm:block">
                      {group.description}
                    </span>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-vsc-border bg-vsc-inset">
                    {group.items.map((entry) => {
                      const displayedKeys = getShortcutKeyGroups(entry, resolvedPlatform);
                      return (
                        <div
                          key={entry.id}
                          data-shortcut-id={entry.id}
                          data-shortcut-keys={displayedKeys.map((keys) => keys.join("+")).join(" | ")}
                          className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-vsc-border-subtle px-3 py-2.5 transition-colors last:border-b-0 hover:bg-vsc-fg-bright/[0.03]"
                        >
                          <div className="min-w-[170px] flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="text-[12.5px] font-medium text-vsc-fg-bright">{entry.title}</span>
                              <span className="inline-flex items-center whitespace-nowrap rounded-full border border-vsc-border bg-vsc-panel px-1.5 py-[1px] text-[10px] leading-[1.35] text-vsc-fg-dim">
                                {entry.scope}
                              </span>
                            </div>
                            <p className="mb-0 mt-0.5 max-w-[470px] text-[11px] leading-relaxed text-vsc-fg-muted">
                              {entry.description}
                            </p>
                          </div>
                          <ShortcutKeycaps groups={displayedKeys} />
                        </div>
                      );
                    })}
                    {group.note && (
                      <div className="flex items-start gap-1.5 border-t border-vsc-border-subtle bg-vsc-panel/60 px-3 py-2 text-[10.5px] leading-relaxed text-vsc-fg-dim">
                        <Info size={12} className="mt-[2px] shrink-0" />
                        <span>{group.note}</span>
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-vsc-border-strong bg-vsc-inset px-6 py-10 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-vsc-panel text-vsc-fg-dim">
              <SearchX size={18} />
            </span>
            <p className="mb-0 mt-3 text-[12.5px] font-medium text-vsc-fg-bright">没有找到匹配的快捷键</p>
            <p className="mb-0 mt-1 max-w-[380px] text-[11px] leading-relaxed text-vsc-fg-muted">
              {emptyDescription}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {hasMatchesOutsideCategory && (
                <button
                  type="button"
                  className={CLEAR_BUTTON_CLASS}
                  onClick={() => {
                    setCategory("all");
                    inputRef.current?.focus();
                  }}
                >
                  在全部快捷键中查看
                </button>
              )}
              <button type="button" className={CLEAR_BUTTON_CLASS} onClick={resetFilters}>
                清除搜索与筛选
              </button>
            </div>
          </div>
        )}

        <p className="mb-0 mt-1 flex items-start gap-1.5 rounded-lg border border-vsc-border bg-vsc-inset px-3 py-2 text-[10.5px] leading-relaxed text-vsc-fg-muted">
          <Info size={12} className="mt-[2px] shrink-0 text-vsc-fg-dim" />
          <span>{platformNote}</span>
        </p>
      </div>
    </section>
  );
}
