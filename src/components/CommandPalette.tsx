/** 单列命令搜索：一行一个动作，说明只在选中项展开；需要参数的命令在同一浮层内展开，不再关闭面板跳窗口。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Search, ChevronRight, List, X } from "lucide-react";
import { isCancelledAction } from "../utils/actionErrors";
import { requestFind } from "../utils/findBridge";
import { recentCommandIds } from "../commands/mru";
import { commonCommandIds, paletteGroups, paletteGroupLabel, paletteFilterShortcut, type PaletteCategoryId } from "../commands/paletteGroups";
import { isDangerousCommand, type ConfirmRequest } from "../commands/confirmation";
import { matchCommands, getCommandDisabledReason, type Command, type CommandContext, type CommandMatch, type CommandRegistry } from "../commands/registry";

/** 结果页里的下一步；在面板内直接可点，不需要再回搜索。 */
export interface PaletteResultAction {
  label: string;
  primary?: boolean;
  run: () => void | Promise<void>;
}

/** 参数层交给宿主渲染；它只通过这些回调与面板通信。 */
export interface ActionLayerApi {
  /** 回到命令列表，保留已输入的搜索词。 */
  back: () => void;
  /** 完成：面板原地显示结果与下一步。 */
  finish: (message: string, actions?: PaletteResultAction[]) => void;
  /** 失败：保留在面板内，不先关闭再报错。 */
  fail: (message: string, actions?: PaletteResultAction[]) => void;
  /** 在面板内请求一次确认（不可逆动作 / 目标变化复述）。 */
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** 关闭整个面板（下一步动作跳转到其他界面时使用）。 */
  close: () => void;
}

interface Props {
  open: boolean;
  registry: CommandRegistry;
  ctx: CommandContext;
  onClose: () => void;
  onError: (message: string) => void;
  onInspectCommand?: (id: string) => void;
  /** 为声明了 paletteLayer 的命令提供参数层；返回 null 时退回原来的关闭并执行。 */
  renderAction?: (commandId: string, api: ActionLayerApi) => ReactNode;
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
const controlClass = "rounded-lg border-0 bg-vsc-fg-bright/5 text-vsc-fg outline-none transition-colors hover:bg-vsc-fg-bright/10 disabled:cursor-default disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-vsc-focus";
const MAX_CONFIRM_PATHS = 50;

export function CommandPalette({ open, registry, ctx, onClose, onError, onInspectCommand, renderAction }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [category, setCategory] = useState<PaletteCategoryId>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [result, setResult] = useState<{ kind: "success" | "error"; message: string; actions?: PaletteResultAction[] } | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [executing, setExecuting] = useState(false);
  const [resultBusy, setResultBusy] = useState(false);
  const [commands, setCommands] = useState(() => registry.all());
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const executingRef = useRef(false);
  const confirmResolver = useRef<((accepted: boolean) => void) | null>(null);
  const mode = query[0] === "?" ? "help" : query[0] === ":" ? "find" : "command";
  const typed = mode === "command" && query.replace(/^>/, "").trim().length > 0;
  const inLayer = actionId !== null || result !== null || confirmRequest !== null || executing;

  useEffect(() => {
    setCommands(registry.all());
    return registry.subscribe(() => setCommands(registry.all()));
  }, [registry]);

  // 过滤候选只列出真的有命令的分类，避免空分组占位。
  const categories = useMemo(() => [
    paletteFilterShortcut,
    ...paletteGroups.filter(group => commands.some(command =>
      !command.hiddenInPalette && command.id !== taskCommandId && (command.paletteGroup ?? "other") === group.id)),
  ], [commands]);
  // 分类可能因命令卸载而消失；此时退回全局，避免留下一个空过滤。
  const activeCategory: PaletteCategoryId = categories.some(item => item.id === category) ? category : "all";
  const recent = useMemo(() => {
    const ids = recentCommandIds().map(id => registry.get(id)?.id);
    return [...new Set(ids)].filter((id): id is string => !!id && id !== taskCommandId && commands.some(command => command.id === id && !command.hiddenInPalette)).slice(0, 10);
  }, [commands, registry, open]);
  const recentIds: readonly string[] = recent.length ? recent : commonCommandIds;

  const matches = useMemo(() => {
    if (!open || mode !== "command") return [];
    let results = matchCommands(commands, query, ctx);
    // 任务取消位于顶部状态区；只有显式搜索时进入命令列表。
    if (!typed) results = results.filter(item => item.command.id !== taskCommandId);
    if (activeCategory !== "all") {
      results = results.filter(item => (item.command.paletteGroup ?? "other") === activeCategory);
    } else if (!typed) {
      // 空查询只给一小撮最近/常用操作，整份命令目录交给输入搜索。
      results = results.filter(item => recentIds.includes(item.command.id));
      results.sort((a, b) => recentIds.indexOf(a.command.id) - recentIds.indexOf(b.command.id));
    }
    return results;
  }, [open, mode, commands, query, ctx, typed, activeCategory, recentIds]);
  const visible = useMemo(() => typed || showDisabled ? matches : matches.filter(item => !item.disabledReason), [matches, typed, showDisabled]);
  const disabledCount = matches.filter(item => item.disabledReason).length;
  const selection = Math.min(active, Math.max(0, visible.length - 1));
  const activeId = visible[selection]?.command.id;
  const listSignature = visible.map(item => item.command.id + ":" + (item.disabledReason ?? "")).join("|");
  const taskCommand = commands.find(command => command.id === taskCommandId);
  const heading = typed
    ? activeCategory === "all" ? null : paletteGroupLabel(activeCategory) + "中的搜索结果"
    : activeCategory === "all" ? (recent.length ? "最近使用" : "常用操作") : paletteGroupLabel(activeCategory);

  useEffect(() => {
    if (open && activeId && !inLayer) onInspectCommand?.(activeId);
  }, [open, activeId, inLayer, onInspectCommand]);

  useEffect(() => {
    if (!open) {
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
      return;
    }
    previousFocus.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActive(0);
    setCategory("all");
    setFilterOpen(false);
    setShowDisabled(false);
    setActionId(null);
    setResult(null);
    setConfirmRequest(null);
    setExecuting(false);
    setResultBusy(false);
    confirmResolver.current = null;
    executingRef.current = false;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => { setActive(0); }, [listSignature]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-index="' + selection + '"]')?.scrollIntoView({ block: "nearest" });
  }, [selection, listSignature]);
  // 确认层打开时焦点默认落在「取消」，避免触发命令的那次 Enter 误确认不可逆动作。
  useEffect(() => {
    if (confirmRequest) confirmCancelRef.current?.focus();
  }, [confirmRequest]);

  if (!open) return null;

  const askConfirm = (request: ConfirmRequest) => new Promise<boolean>(resolve => {
    confirmResolver.current = resolve;
    setConfirmRequest(request);
  });
  const settleConfirm = (accepted: boolean) => {
    const resolve = confirmResolver.current;
    confirmResolver.current = null;
    setConfirmRequest(null);
    resolve?.(accepted);
  };
  const backToList = () => {
    setActionId(null);
    setResult(null);
    setResultBusy(false);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const layerApi: ActionLayerApi = {
    back: backToList,
    close: onClose,
    finish: (message, actions) => {
      setActionId(null);
      setResult({ kind: "success", message, actions });
      setTimeout(() => dialogRef.current?.querySelector<HTMLElement>("[data-palette-result] button")?.focus(), 0);
    },
    fail: (message, actions) => {
      setActionId(null);
      setResult({ kind: "error", message, actions });
      setTimeout(() => dialogRef.current?.querySelector<HTMLElement>("[data-palette-result] button")?.focus(), 0);
    },
    confirm: askConfirm,
  };
  const run = async (match: CommandMatch | undefined) => {
    if (!match || executingRef.current) return;
    const command = registry.get(match.command.id);
    if (!command || getCommandDisabledReason(command, ctx)) return;
    // 需要参数的命令留在面板内展开参数层；其余保持即发即忘。
    if (command.paletteLayer && renderAction) {
      setResult(null);
      setActionId(command.id);
      return;
    }
    if (isDangerousCommand(command.id) || command.paletteConfirm) {
      // 不可逆/需确认的命令不先关闭面板：确认与错误都在面板内完成。
      executingRef.current = true;
      setExecuting(true);
      let accepted = true;
      const executionCtx: CommandContext = {
        ...ctx,
        confirm: async request => {
          const ok = await askConfirm(request);
          if (!ok) accepted = false;
          return ok;
        },
      };
      try {
        await registry.execute(command.id, executionCtx);
        if (!accepted) return;
        onClose();
      } catch (error) {
        if (!isCancelledAction(error)) setResult({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      } finally {
        executingRef.current = false;
        setExecuting(false);
      }
      return;
    }
    onClose();
    try { await registry.execute(command.id, ctx); }
    catch (error) {
      if (!isCancelledAction(error)) onError(error instanceof Error ? error.message : String(error));
    }
  };
  const runResultAction = async (action: PaletteResultAction) => {
    if (resultBusy) return;
    setResultBusy(true);
    try { await action.run(); }
    catch (error) {
      if (!isCancelledAction(error)) setResult(current => current ? { ...current, kind: "error", message: error instanceof Error ? error.message : String(error) } : current);
    } finally { setResultBusy(false); }
  };
  const selectCategory = (id: PaletteCategoryId) => {
    setCategory(id); setActive(0); setFilterOpen(false);
    // 过滤 chip / 菜单项点击后原元素可能消失，焦点必须回到搜索框，Esc 才继续有效。
    inputRef.current?.focus();
  };
  const move = (delta: number) => setActive(value => visible.length ? (value + delta + visible.length) % visible.length : 0);
  const confirmPaths = confirmRequest?.paths ?? [];
  const shownPaths = confirmPaths.slice(0, MAX_CONFIRM_PATHS);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-vsc-backdrop pt-[8vh]" onMouseDown={onClose}>
      <div ref={dialogRef} className={"flex w-[600px] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated shadow-vsc-dialog " + (inLayer ? "h-[72vh] max-h-[76vh]" : "max-h-[76vh]")}
        onMouseDown={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="命令面板"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault(); event.stopPropagation();
            if (confirmRequest) settleConfirm(false);
            else if (result) backToList();
            else if (actionId) backToList();
            else if (filterOpen) setFilterOpen(false);
            else onClose();
          } else if (!inLayer && mode === "command" && event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault(); event.stopPropagation();
            const index = categories.findIndex(item => item.id === activeCategory);
            const next = categories[(index + (event.key === "ArrowDown" ? 1 : -1) + categories.length) % categories.length];
            selectCategory(next.id);
          } else if (event.key === "Tab") {
            const nodes = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('input, select, button:not(:disabled):not([tabindex="-1"])') ?? []);
            const first = nodes[0], last = nodes[nodes.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
        {!inLayer && ctx.operationRunning && taskCommand && (
          <div role="status" className="mx-3 mt-3 flex shrink-0 items-center justify-between gap-2 rounded-xl bg-vsc-fg-bright/5 px-3 py-2 text-[12px] text-vsc-fg">
            <span>Git 任务正在执行…</span>
            <button type="button" className={controlClass + " px-2 py-1"} disabled={!!getCommandDisabledReason(taskCommand, ctx)}
              onClick={() => void run({ command: taskCommand, score: 1 })}>
              {commandLabel(taskCommand)}
            </button>
          </div>
        )}
        {!inLayer && (
          <div className="relative mx-3 mb-2 mt-3 flex shrink-0 items-center gap-1 rounded-xl bg-vsc-editor px-1.5">
            <div className="relative min-w-0 flex-1">
              <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-vsc-fg-muted" />
              <input ref={inputRef} role="combobox" aria-label="搜索命令" aria-expanded={mode === "command"} aria-controls={mode === "command" ? "command-palette-list" : undefined}
                aria-activedescendant={activeId ? "command-option-" + activeId : undefined} aria-autocomplete="list"
                className="w-full rounded-lg border-0 bg-transparent py-2 pl-8 pr-2 text-[14px] text-vsc-fg outline-none placeholder-vsc-fg-dim"
                placeholder="搜索操作…" value={query} spellCheck={false}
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
            {mode === "command" && activeCategory !== "all" && (
              <button type="button" data-palette-active-filter={activeCategory} className="flex shrink-0 items-center gap-1 rounded-lg bg-vsc-selection px-2 py-1 text-[11px] text-vsc-fg-bright outline-none transition-colors hover:bg-vsc-selection-strong focus-visible:ring-1 focus-visible:ring-vsc-focus"
                title="清除分类过滤" onClick={() => selectCategory("all")}>
                {paletteGroupLabel(activeCategory)}<X size={11} />
              </button>
            )}
            {mode === "command" && (
              <button type="button" aria-label="按分类过滤" aria-expanded={filterOpen} aria-haspopup="menu"
                className={"flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus " + (filterOpen || activeCategory !== "all" ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg-muted hover:bg-vsc-fg-bright/5 hover:text-vsc-fg")}
                onClick={() => setFilterOpen(value => !value)}>
                <List size={14} />
              </button>
            )}
            {filterOpen && mode === "command" && (
              <div role="menu" aria-label="命令分类" className="absolute right-0 top-[34px] z-10 max-h-[46vh] w-[190px] overflow-y-auto rounded-xl border border-vsc-fg-bright/10 bg-vsc-editor p-1 shadow-vsc-menu">
                {categories.map(item => {
                  const Icon = item.icon;
                  return <button key={item.id} type="button" role="menuitemradio" aria-checked={activeCategory === item.id} data-palette-category={item.id}
                    className={"flex w-full items-center gap-2 rounded-lg border-none px-2.5 py-1.5 text-left text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-vsc-focus " + (activeCategory === item.id ? "bg-vsc-selection text-vsc-fg-bright" : "bg-transparent text-vsc-fg-muted hover:bg-vsc-hover")}
                    onClick={() => selectCategory(item.id)}>
                    <Icon size={13} className="shrink-0" /><span className="min-w-0 truncate">{item.label}</span>
                  </button>;
                })}
              </div>
            )}
          </div>
        )}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {executing && !confirmRequest ? (
            <div role="status" className="px-4 py-8 text-center text-[12px] text-vsc-fg-muted">正在执行…</div>
          ) : actionId && renderAction ? (
            <div className="flex min-h-0 flex-1 flex-col" data-palette-action={actionId}>
              {renderAction(actionId, layerApi)}
            </div>
          ) : result ? (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 text-[12.5px]" data-palette-result={result.kind}>
              <strong className={result.kind === "error" ? "text-vsc-danger-fg" : "text-vsc-git-added"}>{result.kind === "error" ? "操作未完成" : "已完成"}</strong>
              <div className="whitespace-pre-wrap text-vsc-fg">{result.message}</div>
              <div className="mt-auto flex flex-wrap justify-end gap-2">
                {result.actions?.map(action => (
                  <button key={action.label} type="button" disabled={resultBusy}
                    className={controlClass + " px-3 py-1.5 " + (action.primary ? "bg-vsc-selection" : "")}
                    onClick={() => void runResultAction(action)}>{action.label}</button>
                ))}
                <button type="button" className={controlClass + " px-3 py-1.5"} disabled={resultBusy} onClick={backToList}>返回搜索</button>
                <button type="button" className={controlClass + " bg-vsc-selection px-3 py-1.5"} disabled={resultBusy} onClick={onClose}>完成</button>
              </div>
            </div>
          ) : mode === "help" ? (
            <div className="overflow-y-auto px-4 py-3 text-[12px] text-vsc-fg">
              <div className="mb-2 font-medium">前缀用法</div>
              <ul className="flex flex-col gap-1.5">{PREFIX_HELP.map(item => <li key={item.prefix} className="flex gap-3"><kbd className={controlClass + " w-6 text-center"}>{item.prefix}</kbd><span>{item.meaning}</span></li>)}</ul>
              <div className="mt-3 text-[11px] text-vsc-fg-muted">Enter 执行 · ↑↓ 选择 · Alt+↑↓ 分类过滤 · Shift+Enter 显示不可用 · Tab 切换控件 · Esc 关闭</div>
            </div>
          ) : mode === "find" ? (
            <div className="overflow-y-auto px-4 py-4 text-[12px] text-vsc-fg-muted">按 Enter 在当前文件或对比中查找「{query.slice(1).trim() || "…"}」</div>
          ) : (
            <>
              {heading && <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-1 text-[11px] font-medium text-vsc-fg-muted">
                <span>{heading}</span>
                {!typed && disabledCount > 0 && <button type="button" className="rounded-lg border-0 bg-transparent px-1 py-0.5 text-[11px] font-normal text-vsc-accent-fg outline-none hover:bg-vsc-fg-bright/5 focus-visible:ring-1 focus-visible:ring-vsc-focus"
                  onClick={() => setShowDisabled(value => !value)}>
                  {showDisabled ? "隐藏不可用操作" : `显示不可用操作 (${disabledCount})`}
                </button>}
              </div>}
              <div ref={listRef} id="command-palette-list" role="listbox" aria-label="命令列表" className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
                {visible.map((match, index) => {
                  const detail = typeof match.command.detail === "function" ? match.command.detail(ctx) : match.command.detail;
                  const selected = index === selection;
                  const subtitle = commandSubtitle(match.command);
                  const extra = match.disabledReason ?? detail;
                  return <button key={match.command.id} id={"command-option-" + match.command.id} type="button" role="option" tabIndex={-1}
                    aria-selected={selected} data-index={index} disabled={!!match.disabledReason} aria-disabled={!!match.disabledReason} title={match.disabledReason ?? commandLabel(match.command)}
                    className={"block w-full rounded-lg border-none px-2.5 py-1.5 text-left text-[12.5px] outline-none " + (selected ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg hover:bg-vsc-hover") + (match.disabledReason ? " cursor-default opacity-60" : " cursor-pointer")}
                    onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => void run(match)}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">{commandLabel(match.command)}</span>
                      {match.command.keybindingHint && <kbd className={controlClass + " shrink-0 px-1.5 py-0.5 font-mono text-[10.5px]"}>{match.command.keybindingHint}</kbd>}
                      {selected && !match.disabledReason && <ChevronRight size={13} className="shrink-0" />}
                    </span>
                    {selected && (
                      <span className="mt-0.5 block text-[11px] text-vsc-fg-muted">
                        <span className="block truncate" title={subtitle}>{subtitle}</span>
                        {extra && <span className="block truncate">{extra}</span>}
                      </span>
                    )}
                  </button>;
                })}
              </div>
              {visible.length === 0 && <div role="status" className="px-4 py-6 text-center text-[12px] text-vsc-fg-muted">
                <p>{matches.length > 0 ? "当前没有可用操作" : typed ? "没有匹配的操作" : "暂无操作"}</p>
                {disabledCount > 0 && !showDisabled && !typed && <button type="button" className={controlClass + " mt-3 px-2 py-1"} onClick={() => setShowDisabled(true)}>查看不可用操作</button>}
                {typed && <button type="button" className={controlClass + " mt-3 px-2 py-1"} onClick={() => { setQuery(""); setActive(0); }}>清空搜索</button>}
                {!typed && activeCategory !== "all" && <button type="button" className={controlClass + " mt-3 ml-2 px-2 py-1"} onClick={() => selectCategory("all")}>查看全部命令</button>}
                {!typed && activeCategory === "all" && <p className="mt-2 text-[11px]">输入关键词即可搜索全部命令</p>}
              </div>}
            </>
          )}
          {confirmRequest && (
            <div role="alertdialog" aria-modal="true" aria-label="确认操作" data-palette-confirm
              className="absolute inset-0 z-20 flex flex-col gap-3 overflow-y-auto bg-vsc-elevated px-4 py-4 text-[12.5px]">
              <strong className="text-vsc-git-modified">请确认：{confirmRequest.title}</strong>
              {confirmRequest.workspace && <div className="break-all text-[11.5px] text-vsc-fg-muted">{confirmRequest.workspace}</div>}
              {confirmRequest.message && <div className="whitespace-pre-wrap text-vsc-fg">{confirmRequest.message}</div>}
              {confirmPaths.length > 0 && (
                <div className="rounded-xl bg-vsc-inset p-2.5">
                  <div className="mb-1 text-[11px] text-vsc-fg-muted">影响范围 · 共 {confirmPaths.length} 个{confirmRequest.itemLabel ?? "文件"}</div>
                  <ul className="max-h-[30vh] overflow-y-auto font-mono text-[11.5px] text-vsc-fg">
                    {shownPaths.map(path => <li key={path} className="break-all py-0.5">{path}</li>)}
                  </ul>
                  {confirmPaths.length > MAX_CONFIRM_PATHS && <div className="mt-1 text-[11px] text-vsc-fg-muted">另有 {confirmPaths.length - MAX_CONFIRM_PATHS} 项未显示</div>}
                </div>
              )}
              {confirmRequest.detail && <div className="whitespace-pre-wrap text-vsc-fg">{confirmRequest.detail}</div>}
              <div className="mt-auto flex justify-end gap-2">
                <button ref={confirmCancelRef} type="button" className={controlClass + " px-3 py-1.5"} onClick={() => settleConfirm(false)}>取消</button>
                <button type="button" className="rounded-lg border-0 bg-vsc-git-deleted px-3 py-1.5 text-vsc-fg-on-danger outline-none hover:bg-vsc-danger-solid-hover focus-visible:ring-1 focus-visible:ring-vsc-focus"
                  onClick={() => settleConfirm(true)}>确认执行</button>
              </div>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 bg-vsc-inset px-4 py-2 text-[11px] text-vsc-fg-muted">
          <span>{confirmRequest ? "Esc 取消" : inLayer ? "Esc 返回 · Enter 执行" : "↑↓ 选择 · Enter 执行 · Esc 关闭"}</span>
        </div>
      </div>
    </div>
  );
}
