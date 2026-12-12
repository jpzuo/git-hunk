/** 双栏命令浏览；搜索评分和执行校验继续由命令注册框架负责。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Terminal, ChevronRight } from "lucide-react";
import { isCancelledAction } from "../utils/actionErrors";
import { requestFind } from "../utils/findBridge";
import { recentCommandIds } from "../commands/mru";
import { commonCommandIds, paletteSidebarGroups, paletteGroupLabel, paletteShortcuts, type PaletteCategoryId } from "../commands/paletteGroups";
import { matchCommands, getCommandDisabledReason, type Command, type CommandContext, type CommandMatch, type CommandRegistry } from "../commands/registry";

interface Props {
  open: boolean;
  registry: CommandRegistry;
  ctx: CommandContext;
  onClose: () => void;
  onError: (message: string) => void;
  onInspectCommand?: (id: string) => void;
}

const PREFIX_HELP = [
  { prefix: ">", meaning: "执行命令（默认模式）" },
  { prefix: ":", meaning: "在当前文件/对比中查找" },
  { prefix: "?", meaning: "显示这份帮助" },
];
const taskCommandId = "git.cancelOperation";
const chineseTitleSuffix = /\s*[（(]([^()（）]*[一-龥][^()（）]*)[)）]$/;
const commandLabel = (command: Command) => command.title.match(chineseTitleSuffix)?.[1] ?? command.title;
const commandSubtitle = (command: Command) => {
  const name = command.title.replace(chineseTitleSuffix, "").trim();
  return name && name !== commandLabel(command) ? name : command.id;
};
const controlClass = "rounded border-0 bg-white/5 text-[#dfe1e5] outline-none focus-visible:ring-1 focus-visible:ring-[#6b8ac5]";

export function CommandPalette({ open, registry, ctx, onClose, onError, onInspectCommand }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [category, setCategory] = useState<PaletteCategoryId>("recent");
  const [scope, setScope] = useState<"all" | "category">("all");
  const [showDisabled, setShowDisabled] = useState(false);
  const [commands, setCommands] = useState(() => registry.all());
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const mode = query[0] === "?" ? "help" : query[0] === ":" ? "find" : "command";
  const typed = mode === "command" && query.replace(/^>/, "").trim().length > 0;

  useEffect(() => {
    setCommands(registry.all());
    return registry.subscribe(() => setCommands(registry.all()));
  }, [registry]);

  const categories = useMemo(() => [
    ...paletteShortcuts,
    ...paletteSidebarGroups.filter(group => commands.some(command =>
      !command.hiddenInPalette && command.id !== taskCommandId && (command.paletteGroup ?? "other") === group.id)),
  ], [commands]);
  const selectedCategory = categories.find(item => item.id === category) ?? categories[0];
  const categoryId = selectedCategory.id;
  const recent = useMemo(() => {
    const ids = recentCommandIds().map(id => registry.get(id)?.id);
    return [...new Set(ids)].filter((id): id is string => !!id && id !== taskCommandId && commands.some(command => command.id === id && !command.hiddenInPalette)).slice(0, 10);
  }, [commands, registry, open]);
  const recentIds: readonly string[] = recent.length ? recent : commonCommandIds;
  const categoryLabel = categoryId === "recent" && !recent.length ? "常用命令" : selectedCategory.label;

  const matches = useMemo(() => {
    if (!open || mode !== "command") return [];
    let results = matchCommands(commands, query, ctx);
    // 任务取消位于顶部状态区；只有显式搜索时进入命令列表。
    if (!typed) results = results.filter(item => item.command.id !== taskCommandId);
    if (!typed || scope === "category") {
      if (categoryId === "recent") {
        results = results.filter(item => recentIds.includes(item.command.id));
        if (!typed) results.sort((a, b) => recentIds.indexOf(a.command.id) - recentIds.indexOf(b.command.id));
      } else if (categoryId !== "all") {
        results = results.filter(item => (item.command.paletteGroup ?? "other") === categoryId);
      }
    }
    return results;
  }, [open, mode, commands, query, ctx, typed, scope, categoryId, recentIds]);
  const visible = useMemo(() => typed || showDisabled ? matches : matches.filter(item => !item.disabledReason), [matches, typed, showDisabled]);
  const disabledCount = matches.filter(item => item.disabledReason).length;
  const selection = Math.min(active, Math.max(0, visible.length - 1));
  const activeId = visible[selection]?.command.id;
  const listSignature = visible.map(item => item.command.id + ":" + (item.disabledReason ?? "")).join("|");
  const taskCommand = commands.find(command => command.id === taskCommandId);
  const showGroup = typed && scope === "all" || categoryId === "recent" || categoryId === "all";

  useEffect(() => {
    if (open && activeId) onInspectCommand?.(activeId);
  }, [open, activeId, onInspectCommand]);

  useEffect(() => {
    if (!open) {
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
      return;
    }
    previousFocus.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActive(0);
    setCategory("recent");
    setScope("all");
    setShowDisabled(false);
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => { setActive(0); }, [listSignature]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-index="' + selection + '"]')?.scrollIntoView({ block: "nearest" });
  }, [selection, listSignature]);

  if (!open) return null;

  const run = async (match: CommandMatch | undefined) => {
    if (!match) return;
    const command = registry.get(match.command.id);
    if (!command || getCommandDisabledReason(command, ctx)) return;
    onClose();
    try { await registry.execute(command.id, ctx); }
    catch (error) {
      if (!isCancelledAction(error)) onError(error instanceof Error ? error.message : String(error));
    }
  };
  const selectCategory = (id: PaletteCategoryId) => { setCategory(id); setActive(0); };
  const move = (delta: number) => setActive(value => visible.length ? (value + delta + visible.length) % visible.length : 0);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[8vh]" onMouseDown={onClose}>
      <div ref={dialogRef} className="flex max-h-[84vh] w-[860px] max-w-[94vw] flex-col overflow-hidden rounded-lg border border-white/10 bg-[#2b2d30] shadow-[0_12px_36px_rgba(0,0,0,0.55)]"
        onMouseDown={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="命令面板"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
          else if (mode === "command" && event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault(); event.stopPropagation();
            const index = categories.findIndex(item => item.id === categoryId);
            const next = categories[(index + (event.key === "ArrowDown" ? 1 : -1) + categories.length) % categories.length];
            selectCategory(next.id);
            if ((event.target as HTMLElement).hasAttribute("data-palette-category")) dialogRef.current?.querySelector<HTMLButtonElement>('[data-palette-category="' + next.id + '"]')?.focus();
          } else if (event.key === "Tab") {
            const nodes = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('input, select, button:not(:disabled):not([tabindex="-1"])') ?? []);
            const first = nodes[0], last = nodes[nodes.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
        <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3 text-[12px] text-[#dfe1e5]"><Terminal size={14} /><span className="font-medium">查找操作</span><span className="ml-auto text-[11px] text-[#9da0a8]">双 Shift · Ctrl+Shift+P</span></div>
        {ctx.operationRunning && taskCommand && (
          <div role="status" className="mx-3 mb-2 flex shrink-0 items-center justify-between gap-2 rounded bg-white/5 px-3 py-2 text-[12px] text-[#dfe1e5]">
            <span>Git 任务正在执行…</span>
            <button type="button" className={controlClass + " px-2 py-1"} disabled={!!getCommandDisabledReason(taskCommand, ctx)}
              onClick={() => void run({ command: taskCommand, score: 1 })}>
              <span className="block">{commandLabel(taskCommand)}</span>
              <span className="mt-0.5 block text-[11px] text-[#aeb2ba]">{commandSubtitle(taskCommand)}</span>
            </button>
          </div>
        )}
        <div className="mx-3 mb-3 flex shrink-0 flex-wrap gap-1 rounded-md bg-[#222427] p-1">
          <div className="relative min-w-0 flex-1 basis-[180px]">
            <Search size={16} className="pointer-events-none absolute left-3 top-3 text-[#9da0a8]" />
            <input ref={inputRef} role="combobox" aria-label="搜索命令" aria-expanded={mode === "command"} aria-controls={mode === "command" ? "command-palette-list" : undefined}
              aria-activedescendant={activeId ? "command-option-" + activeId : undefined} aria-autocomplete="list"
              className="w-full rounded border-0 bg-transparent py-2 pl-9 pr-3 text-[14px] text-[#dfe1e5] outline-none placeholder-[#868a93]"
              placeholder="搜索操作，例如：合并分支、拉取、提交…" value={query} spellCheck={false}
              onChange={event => { setQuery(event.target.value); setActive(0); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
                if (mode === "command" && ["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(event.key)) {
                  event.preventDefault();
                  if (event.key === "ArrowDown") move(1);
                  else if (event.key === "ArrowUp") move(-1);
                  else setActive(Math.max(0, Math.min(visible.length - 1, selection + (event.key === "PageDown" ? 10 : -10))));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  if (mode === "find") { onClose(); requestFind(query.slice(1).trim() || undefined); }
                  else if (mode === "command" && event.shiftKey) setShowDisabled(value => !value);
                  else if (mode === "command") void run(visible[selection]);
                }
              }} />
          </div>
          {mode === "command" && <select aria-label="搜索范围" value={scope} className="max-w-full rounded border-0 bg-[#222427] px-2 text-[12px] text-[#aeb2ba] outline-none hover:text-[#dfe1e5] focus-visible:ring-1 focus-visible:ring-[#6b8ac5]"
            onChange={event => { setScope(event.target.value as "all" | "category"); setActive(0); }}>
            <option value="all">全部命令</option><option value="category">仅当前分类</option>
          </select>}
        </div>
        {mode === "help" ? (
          <div className="overflow-y-auto px-4 py-3 text-[12px] text-[#cccccc]">
            <div className="mb-2 font-medium">前缀用法</div>
            <ul className="flex flex-col gap-1.5">{PREFIX_HELP.map(item => <li key={item.prefix} className="flex gap-3"><kbd className={controlClass + " w-6 text-center"}>{item.prefix}</kbd><span>{item.meaning}</span></li>)}</ul>
            <div className="mt-3 text-[11px] text-[#9da0a8]">Enter 执行 · ↑↓ 选择命令 · Alt+↑↓ 切换分类 · Tab 切换控件 · Shift+Enter 切换不可用命令 · Esc 关闭</div>
          </div>
        ) : mode === "find" ? (
          <div className="overflow-y-auto px-4 py-4 text-[12px] text-[#9da0a8]">按 Enter 在当前文件或对比中查找「{query.slice(1).trim() || "…"}」</div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1" data-testid="command-palette-columns">
              <nav aria-label="命令分类" className="w-[160px] min-w-[112px] max-w-[35%] shrink-0 overflow-y-auto bg-[#27292c] px-2 py-2">
                {categories.map((item, index) => {
                  const Icon = item.icon;
                  return <button key={item.id} type="button" data-palette-category={item.id} aria-current={categoryId === item.id ? "true" : undefined}
                    className={(index === 2 ? "mt-3 " : "") + "flex w-full items-center gap-2 rounded px-2 py-2 text-left text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#6b8ac5] " + (categoryId === item.id ? "bg-white/10 text-[#dfe1e5]" : "text-[#aeb2ba] hover:bg-white/5")}
                    onClick={() => selectCategory(item.id)}>
                    <Icon size={14} className="shrink-0" /><span className="min-w-0">{item.label}</span>
                  </button>;
                })}
              </nav>
              <section aria-label="分类命令" className="flex min-w-0 flex-1 flex-col">
                {(typed || (categoryId === "recent" && !recent.length)) && <div className="shrink-0 px-4 pb-1 pt-2 text-[12px] font-medium text-[#aeb2ba]">
                  {typed ? (scope === "all" ? "全部命令中的搜索结果" : categoryLabel + "中的搜索结果") : categoryLabel}
                </div>}
                <div ref={listRef} id="command-palette-list" role="listbox" aria-label="命令列表" className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
                  {visible.map((match, index) => {
                    const detail = typeof match.command.detail === "function" ? match.command.detail(ctx) : match.command.detail;
                    return <button key={match.command.id} id={"command-option-" + match.command.id} type="button" role="option" tabIndex={-1}
                      aria-selected={index === selection} data-index={index} disabled={!!match.disabledReason} aria-disabled={!!match.disabledReason} title={match.disabledReason ?? commandLabel(match.command)}
                      className={"flex w-full items-center justify-between gap-2 rounded border-none px-2 py-2 text-left text-[12.5px] outline-none " + (index === selection ? "bg-[#2e436e] text-[#dfe1e5]" : "text-[#dfe1e5] hover:bg-white/5") + (match.disabledReason ? " cursor-default opacity-60" : " cursor-pointer")}
                      onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => void run(match)}>
                      <span className="min-w-0 flex-1"><span className="block truncate">{commandLabel(match.command)}</span>
                        <span className="mt-0.5 block truncate text-[11px] text-[#aeb2ba]" title={commandSubtitle(match.command)}>{commandSubtitle(match.command)}</span>
                        {(match.disabledReason || detail) && <span className="mt-0.5 block text-[11px] opacity-85">{match.disabledReason ?? detail}</span>}
                      </span>
                      <span className="flex max-w-[45%] shrink-0 flex-wrap items-center justify-end gap-2">
                        {index === selection && !match.disabledReason && <ChevronRight size={13} />}
                        {match.command.keybindingHint && <kbd className={controlClass + " px-1.5 py-0.5 font-mono text-[10.5px]"}>{match.command.keybindingHint}</kbd>}
                        {showGroup && <span className="text-[11px] text-[#aeb2ba]">{paletteGroupLabel(match.command.paletteGroup)}</span>}
                      </span>
                    </button>;
                  })}
                </div>
                {visible.length === 0 && <div role="status" className="px-4 py-6 text-center text-[12px] text-[#9da0a8]">
                  <p>{matches.length > 0 ? "当前分类没有可用命令" : typed ? "没有匹配的命令" : "当前分类暂无命令"}</p>
                  {disabledCount > 0 && !showDisabled && !typed && <button type="button" className={controlClass + " mt-3 px-2 py-1"} onClick={() => setShowDisabled(true)}>查看不可用命令</button>}
                  <button type="button" className={controlClass + " mt-3 ml-2 px-2 py-1"} onClick={() => { selectCategory("all"); setScope("all"); if (typed && scope === "all") setQuery(""); }}>
                    {typed && scope === "all" ? "清空搜索并浏览全部命令" : "查看全部命令"}
                  </button>
                </div>}
              </section>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 bg-[#27292c] px-3 py-2 text-[11px] text-[#9da0a8]">
              <span>↑↓ 选择 · Alt+↑↓ 分类 · Enter 执行 · Esc 关闭 · {visible.length} 个结果{disabledCount > 0 && (" · " + disabledCount + " 个不可用")}</span>
              {typed ? <span>搜索时展示不可用命令</span> : <button type="button" className="rounded px-1.5 py-0.5 text-[#6bb8ff] outline-none focus-visible:ring-1 focus-visible:ring-[#6b8ac5]" onClick={() => setShowDisabled(value => !value)}>
                {showDisabled ? "隐藏不可用命令" : "显示不可用命令"} (Shift+Enter)
              </button>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
