/**
 * 内置多实例流式脚本输出控制台（用于「脚本」主视图）。
 *
 * 支持：
 * - 多并发运行实例标签切换（pnpm dev / cargo test 等可同时运行）
 * - ANSI SGR 彩色输出渲染与可点击 http(s) URL（通过 Tauri opener 打开默认浏览器）
 * - 自动滚动到底部锁定、关键词过滤日志、停止/重启/清空/复制日志
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowDownToLine,
  Check,
  CheckCircle2,
  Copy,
  Eraser,
  Filter,
  Play,
  RotateCw,
  Search,
  Square,
  Plus,
  Terminal as TerminalIcon,
  X,
  XCircle,
} from "lucide-react";
import { IconButton } from "./IconButton";
import { parseAnsiLine, type AnsiSegment } from "../utils/ansi";
import { filterTerminalNoiseLines, stripAnsiCodes, type LogFilterState } from "../utils/terminalLogFilter";
import type { ScriptItem, ScriptLogLine, ScriptRunRecord } from "../types";
import { sameWorkspace } from "../utils/workspaceIdentity";
import type { RepositoryApi } from "../api";
import type { TerminalRecord } from "../hooks/useTerminals";
import { TerminalView } from "./TerminalView";

/** 工作区路径的最后一段，用于在运行实例标签上区分不同工作区。 */
function workspaceBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

interface Props {
  runs: ScriptRunRecord[];
  activeRunId: string | null;
  /** 当前工作区；用于标注属于其它工作区的运行实例，避免停止时搞错对象。 */
  workspace?: string | null;
  onSelectRun: (runId: string) => void;
  onStopRun: (runId: string) => void;
  onRestartRun: (run: ScriptRunRecord) => void;
  onClearLogs: (runId: string) => void;
  /** 关闭运行实例标签；运行中的脚本会先等后端停止成功再关闭，因此可能是异步的。 */
  onCloseRunTab: (runId: string) => void | Promise<void>;
  onRunQuickScript?: (script: ScriptItem) => void;
  quickScripts?: ScriptItem[];
  terminals?: TerminalRecord[];
  activeTerminalId?: string | null;
  api?: RepositoryApi;
  onSelectTerminal?: (terminalId: string) => void;
  /** 关闭终端标签；会先等后端结束终端进程树再关闭，因此可能是异步的。 */
  onCloseTerminal?: (terminalId: string) => void | Promise<void>;
  onOpenTerminal?: () => void;
  /** 终端右击复制成功后回调，用于在右下角提示。 */
  onTerminalCopied?: () => void;
}

function handleOpenExternalUrl(url: string) {
  openUrl(url).catch(() => {
    window.open(url, "_blank", "noopener,noreferrer");
  });
}

/**
 * 关闭动作可能是异步的（等待后端停掉进程树）。错误由调用方通过 onError 汇报，
 * 这里只负责吞掉 rejection，避免事件处理器里出现 unhandled rejection。
 */
function settleCloseAction(result: void | Promise<void> | undefined) {
  if (result && typeof (result as Promise<void>).then === "function") {
    void Promise.resolve(result).catch(() => {});
  }
}

/** 双击 Tab 栏时，只有真正落在空白处（而非标签/关闭按钮/加号等交互元素）才创建终端。 */
const TAB_BAR_INTERACTIVE_SELECTOR =
  "[data-run-id], [data-terminal-id], button, a, input, textarea, select, [role='button'], [role='tab']";

/** One log line; memoized so appended output only parses and renders the new lines. */
const ScriptLogRow = React.memo(function ScriptLogRow({ line }: { line: ScriptLogLine }) {
  const segs = parseAnsiLine(line.text);
  const grouped: Array<{ url?: string; items: AnsiSegment[] }> = [];
  for (const seg of segs) {
    const prev = grouped[grouped.length - 1];
    if (seg.url && prev && prev.url === seg.url) {
      prev.items.push(seg);
    } else {
      grouped.push({ url: seg.url, items: [seg] });
    }
  }
  const renderSegSpan = (seg: AnsiSegment, key: number) => {
    const style: React.CSSProperties = {};
    if (seg.style.fg) style.color = seg.style.fg;
    if (seg.style.bold) style.fontWeight = 600;
    if (seg.style.dim) style.opacity = 0.7;
    if (!seg.url && seg.style.underline) style.textDecoration = "underline";
    return (
      <span key={key} style={style}>
        {seg.text}
      </span>
    );
  };
  return (
    <div className={`whitespace-pre-wrap break-all ${line.stream === "system" ? "text-vsc-fg-dim italic" : ""}`}>
      {grouped.length === 0
        ? " "
        : grouped.map((grp, gi) =>
            grp.url ? (
              <a
                key={gi}
                href={grp.url}
                className="cursor-pointer text-vsc-accent-fg underline decoration-1 underline-offset-2 hover:text-vsc-accent-fg hover:brightness-125"
                title={`在默认浏览器打开 ${grp.url}`}
                onClick={(e) => {
                  e.preventDefault();
                  handleOpenExternalUrl(grp.url!);
                }}
              >
                {grp.items.map((it, ii) => renderSegSpan(it, ii))}
              </a>
            ) : (
              <React.Fragment key={gi}>
                {grp.items.map((it, ii) => renderSegSpan(it, ii))}
              </React.Fragment>
            ),
          )}
    </div>
  );
});

function RunStatusDot({ status }: { status: ScriptRunRecord["status"] }) {
  if (status === "running") {
    return <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-vsc-git-added" />;
  }
  if (status === "success") {
    return <CheckCircle2 size={12} className="shrink-0 text-vsc-git-added" />;
  }
  if (status === "failed") {
    return <XCircle size={12} className="shrink-0 text-vsc-danger" />;
  }
  return <Square size={10} className="shrink-0 text-vsc-fg-dim" />;
}

export const ScriptRunnerConsole = React.memo(function ScriptRunnerConsole({
  runs,
  activeRunId,
  workspace = null,
  onSelectRun,
  onStopRun,
  onRestartRun,
  onClearLogs,
  onCloseRunTab,
  onRunQuickScript,
  quickScripts = [],
  terminals = [],
  activeTerminalId = null,
  api,
  onSelectTerminal,
  onCloseTerminal,
  onOpenTerminal,
  onTerminalCopied,
}: Props) {
  const terminalActive = Boolean(activeTerminalId && terminals.some((item) => item.terminal_id === activeTerminalId));
  const activeRun = useMemo(
    () => runs.find((r) => r.run_id === activeRunId) ?? runs[runs.length - 1] ?? null,
    [runs, activeRunId],
  );

  const [autoScroll, setAutoScroll] = useState(true);
  const [hideNoise, setHideNoise] = useState(true);
  const [logFilter, setLogFilter] = useState("");
  const [copied, setCopied] = useState(false);
  const logContainerRef = useRef<HTMLDivElement>(null);
  const runTabsRef = useRef<HTMLDivElement>(null);

  // Noise filtering is incremental: lines are append-only, so the result for the
  // already-processed prefix (and its warning-block state) is reused on every chunk.
  const noiseCache = useRef<{ runId: string; count: number; last: ScriptLogLine | undefined; lines: ScriptLogLine[]; hiddenCount: number; state: LogFilterState } | null>(null);
  const { displayedLines, hiddenNoiseCount } = useMemo(() => {
    if (!activeRun) return { displayedLines: [], hiddenNoiseCount: 0 };
    const all = activeRun.partial_line
      ? [
          ...activeRun.lines,
          {
            id: -1,
            stream: "stdout" as const,
            text: activeRun.partial_line,
            plain: stripAnsiCodes(activeRun.partial_line),
          },
        ]
      : activeRun.lines;

    let base: { lines: ScriptLogLine[]; hiddenCount: number };
    if (!hideNoise) {
      base = { lines: all, hiddenCount: 0 };
    } else {
      const cached = noiseCache.current;
      const reusable = cached && cached.runId === activeRun.run_id && cached.count <= activeRun.lines.length
        && activeRun.lines[cached.count - 1] === cached.last;
      if (reusable) {
        const tail = filterTerminalNoiseLines(activeRun.lines.slice(cached.count), cached.state);
        base = { lines: [...cached.lines, ...tail.lines], hiddenCount: cached.hiddenCount + tail.hiddenCount };
        if (!activeRun.partial_line) {
          noiseCache.current = { runId: activeRun.run_id, count: activeRun.lines.length, last: activeRun.lines[activeRun.lines.length - 1], lines: base.lines, hiddenCount: base.hiddenCount, state: { inWarningBlock: tail.inWarningBlock } };
        }
      } else {
        const full = filterTerminalNoiseLines(activeRun.lines);
        noiseCache.current = { runId: activeRun.run_id, count: activeRun.lines.length, last: activeRun.lines[activeRun.lines.length - 1], lines: full.lines, hiddenCount: full.hiddenCount, state: { inWarningBlock: full.inWarningBlock } };
        const tail = activeRun.partial_line ? filterTerminalNoiseLines([all[all.length - 1]], full) : { lines: [], hiddenCount: 0 };
        base = { lines: [...full.lines, ...tail.lines], hiddenCount: full.hiddenCount + tail.hiddenCount };
      }
    }
    const q = logFilter.trim().toLowerCase();
    const filtered = q
      ? base.lines.filter((l) => (l.plain ?? stripAnsiCodes(l.text)).toLowerCase().includes(q))
      : base.lines;
    return {
      displayedLines: filtered,
      hiddenNoiseCount: base.hiddenCount,
    };
  }, [activeRun, hideNoise, logFilter]);

  useEffect(() => {
    if (!autoScroll || !activeRun) return;
    const el = logContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [autoScroll, activeRun?.run_id, displayedLines.length, activeRun?.partial_line]);

  useEffect(() => {
    const container = runTabsRef.current;
    const runId = activeRun?.run_id;
    if (!container || !runId) return;
    for (const child of Array.from(container.children)) {
      if (child instanceof HTMLElement && child.getAttribute("data-run-id") === runId) {
        child.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
        break;
      }
    }
  }, [activeRun?.run_id, runs.length]);

  const handleScroll = useCallback(() => {
    const el = logContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance > 36 && autoScroll) {
      setAutoScroll(false);
    } else if (distance <= 8 && !autoScroll) {
      setAutoScroll(true);
    }
  }, [autoScroll]);

  const handleCopyAll = useCallback(() => {
    if (!activeRun) return;
    const plain = displayedLines.map((l) => l.plain ?? stripAnsiCodes(l.text)).join("\n");
    void navigator.clipboard.writeText(plain);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }, [activeRun, displayedLines]);

  /**
   * 双击运行实例 Tab 栏空白处创建终端。事件委托在整条 Tab 栏上：
   * - 空 Tab 栏（没有运行实例/终端）同样可以双击；
   * - 落在运行标签、终端标签、关闭按钮、+ 按钮等交互元素上不触发；
   * - 阻止默认文字选中与冒泡，保证一次双击只调用一次 onOpenTerminal。
   */
  const handleTabBarDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!onOpenTerminal) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(TAB_BAR_INTERACTIVE_SELECTOR)) return;
      event.preventDefault();
      event.stopPropagation();
      onOpenTerminal();
    },
    [onOpenTerminal],
  );

  const statusText =
    activeRun?.status === "running"
      ? "运行中"
      : activeRun?.status === "success"
        ? `已退出 (code ${activeRun.exit_code ?? 0})`
        : activeRun?.status === "stopped"
          ? "已手动停止"
          : `运行失败 (code ${activeRun?.exit_code ?? -1})`;

  const statusBadgeClass =
    activeRun?.status === "running"
      ? "bg-vsc-git-added/15 text-vsc-git-added"
      : activeRun?.status === "success"
        ? "bg-vsc-git-added/10 text-vsc-git-added"
        : activeRun?.status === "stopped"
          ? "bg-vsc-elevated text-vsc-fg-muted"
          : "bg-vsc-danger/15 text-vsc-danger-fg";

  return (
    <div className="m-1.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-vsc-inset">
      {/* 顶部运行实例 Tab 条 */}
      <div
        data-run-tabs-bar="true"
        className="flex h-[34px] shrink-0 select-none items-center bg-vsc-inset px-1.5"
        onDoubleClick={handleTabBarDoubleClick}
      >
        {onOpenTerminal && <button type="button" title="新建内置终端" className="mx-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright" onClick={onOpenTerminal}><Plus size={14} /></button>}
        <div
          ref={runTabsRef}
          data-run-tabs="true"
          title={onOpenTerminal ? "双击空白处新建内置终端" : undefined}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-none"
          onWheel={(e) => {
            if (e.deltaY !== 0) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
        >
          {runs.map((run) => {
            const isActive = run.run_id === activeRun?.run_id;
            return (
              <div
                key={run.run_id}
                data-run-id={run.run_id}
                className={`group flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[11.5px] transition-colors ${
                  isActive
                    ? "bg-vsc-selection text-vsc-fg-bright"
                    : "text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg"
                }`}
                title={`${run.script.display_command} (${run.script.cwd})`}
                onClick={() => onSelectRun(run.run_id)}
              >
                <RunStatusDot status={run.status} />
                <span className="whitespace-nowrap font-medium">{run.script.name}</span>
                {run.workspace && workspace && !sameWorkspace(run.workspace, workspace) && (
                  <span
                    className="max-w-[120px] shrink-0 truncate rounded-full bg-vsc-elevated px-1.5 py-px font-mono text-[10px] text-vsc-fg-muted"
                    title={`属于工作区：${run.workspace}`}
                  >
                    {workspaceBasename(run.workspace)}
                  </span>
                )}
                {run.script.cwd !== "." && (
                  <span className="whitespace-nowrap font-mono text-[10px] text-vsc-fg-dim">
                    {run.script.cwd}
                  </span>
                )}
                <button
                  type="button"
                  title={run.status === "running" ? "停止并关闭输出标签" : "关闭输出标签"}
                  className="ml-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-vsc-fg-dim opacity-70 hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation();
                    settleCloseAction(onCloseRunTab(run.run_id));
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          {terminals.map((terminal) => {
            const isActive = terminalActive && terminal.terminal_id === activeTerminalId;
            return (
              <div
                key={terminal.terminal_id}
                data-terminal-id={terminal.terminal_id}
                className={"group flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[11.5px] transition-colors " + (isActive ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg")}
                title={terminal.title + " (" + terminal.cwd + ")"}
                onClick={() => onSelectTerminal?.(terminal.terminal_id)}
              >
                <TerminalIcon size={12} className={terminal.status === "running" ? "text-vsc-git-added" : "text-vsc-fg-dim"} />
                <span className="font-medium">{terminal.title}</span>
                <button type="button" title="关闭终端并结束 Shell" className="ml-0.5 flex h-4 w-4 items-center justify-center rounded-lg border-none bg-transparent text-vsc-fg-dim hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright" onClick={(event) => { event.stopPropagation(); settleCloseAction(onCloseTerminal?.(terminal.terminal_id)); }}><X size={11} /></button>
              </div>
            );
          })}
        </div>
      </div>

      {/* 工具栏：命令信息 + 状态 + 过滤 + 纯图标控制 */}
      {!terminalActive && activeRun && (
        <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 bg-vsc-inset px-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className={`shrink-0 rounded-full px-2 py-px text-[10.5px] ${statusBadgeClass}`}>
              {statusText}
            </span>
            <span
              className="truncate font-mono text-[11.5px] text-vsc-fg"
              title={`${activeRun.script.display_command} (工作目录: ${activeRun.script.cwd})`}
            >
              $ {activeRun.script.display_command}
            </span>
            {activeRun.script.cwd !== "." && (
              <span className="shrink-0 rounded-full bg-vsc-elevated px-2 py-px font-mono text-[10px] text-vsc-fg-muted">
                {activeRun.script.cwd}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <div className="relative mr-1 flex h-[22px] w-[160px] items-center rounded-lg bg-vsc-input px-1.5 focus-within:ring-1 focus-within:ring-vsc-accent/70">
              <Search size={11} className="shrink-0 text-vsc-fg-dim" />
              <input
                type="text"
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                placeholder="过滤日志…"
                className="ml-1 w-full border-none bg-transparent text-[11px] text-vsc-fg placeholder-vsc-fg-dim outline-none"
              />
              {logFilter && (
                <button
                  type="button"
                  title="清除过滤"
                  className="cursor-pointer rounded-md border-none bg-transparent p-0 text-vsc-fg-dim hover:text-vsc-fg-bright"
                  onClick={() => setLogFilter("")}
                >
                  <X size={11} />
                </button>
              )}
            </div>

            {activeRun.status === "running" ? (
              <IconButton
                tooltip="停止进程"
                variant="danger"
                icon={<Square size={12} className="fill-current" />}
                onClick={() => onStopRun(activeRun.run_id)}
              />
            ) : null}
            <IconButton
              tooltip="重新运行"
              icon={<RotateCw size={12.5} />}
              onClick={() => onRestartRun(activeRun)}
            />
            <IconButton
              tooltip={
                hideNoise
                  ? hiddenNoiseCount > 0
                    ? `已隐藏 ${hiddenNoiseCount} 条警告与信息（点击展示原始全部输出）`
                    : "已开启隐藏警告与信息类输出（点击切换）"
                  : "点击隐藏警告与信息类输出"
              }
              variant={hideNoise ? "active" : "ghost"}
              icon={<Filter size={12.5} />}
              onClick={() => setHideNoise((v) => !v)}
            />
            <IconButton
              tooltip={autoScroll ? "已锁定自动滚到底部" : "锁定自动滚到底部"}
              variant={autoScroll ? "active" : "ghost"}
              icon={<ArrowDownToLine size={12.5} />}
              onClick={() => {
                setAutoScroll((v) => !v);
                if (!autoScroll && logContainerRef.current) {
                  logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
                }
              }}
            />
            <IconButton
              tooltip={copied ? "已复制日志" : "复制当前日志"}
              icon={copied ? <Check size={12.5} className="text-vsc-git-added" /> : <Copy size={12.5} />}
              onClick={handleCopyAll}
            />
            <IconButton
              tooltip="清空日志输出"
              align="right"
              icon={<Eraser size={12.5} />}
              onClick={() => onClearLogs(activeRun.run_id)}
            />
          </div>
        </div>
      )}

      {/* ANSI 彩色日志流输出区 */}
      {terminalActive && api ? (
        <div className="relative min-h-0 flex-1 overflow-hidden bg-vsc-editor">
          {terminals.map((terminal) => (
            <TerminalView key={terminal.terminal_id} terminal={terminal} active={terminal.terminal_id === activeTerminalId} api={api} onCopied={onTerminalCopied} />
          ))}
        </div>
      ) : !activeRun ? (
        <div className="flex min-h-0 flex-1 select-none flex-col items-center justify-center bg-vsc-inset px-6 text-center">
          <TerminalIcon size={40} className="mb-3 text-vsc-fg-dim opacity-55" />
          <h3 className="m-0 mb-1.5 text-[14px] font-medium text-vsc-fg">项目脚本运行控制台</h3>
          <p className="m-0 max-w-[420px] text-[12px] leading-relaxed text-vsc-fg-dim">
            点击上方 +、双击标签栏空白处或点击左侧终端按钮可直接打开内置终端；也可以从左侧选择项目脚本运行。
          </p>
          {quickScripts.length > 0 && onRunQuickScript && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
              {quickScripts.slice(0, 6).map((script) => (
                <button key={script.id} type="button" className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-vsc-elevated px-3 py-1 text-[11.5px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright" title={script.display_command} onClick={() => onRunQuickScript(script)}>
                  <Play size={11} className="text-vsc-git-added" />
                  <span>{script.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : !terminalActive && <div
        ref={logContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-auto bg-vsc-inset px-3 py-2 font-mono text-[12px] leading-[19px] text-vsc-fg select-text"
      >
        {displayedLines.length === 0 ? (
          <div className="py-6 text-[11.5px] text-vsc-fg-dim">
            {logFilter
              ? "没有匹配当前过滤条件的日志行"
              : activeRun?.status === "running"
                ? hiddenNoiseCount > 0
                  ? `进程运行中（已自动隐藏 ${hiddenNoiseCount} 条警告与提示信息）…`
                  : "进程已启动，等待输出…"
                : hiddenNoiseCount > 0
                  ? `已自动隐藏 ${hiddenNoiseCount} 条警告与提示信息`
                  : "暂无日志输出"}
          </div>
        ) : (
          displayedLines.map((line) => <ScriptLogRow key={line.id} line={line} />)
        )}
      </div>}
    </div>
  );
});
