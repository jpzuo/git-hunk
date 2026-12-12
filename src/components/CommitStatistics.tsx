import { useEffect, useRef, useState } from "react";
import { ChartPie, GitBranch, LoaderCircle, X } from "lucide-react";
import type { RepositoryApi } from "../api";
import type { AuthorStats } from "../historyTypes";
import { IconButton } from "./IconButton";
import { AuthorBreakdown } from "./AuthorBreakdown";

interface Props {
  api: Pick<RepositoryApi, "commitStatistics" | "cancelCommitStatistics">;
  branch: string;
  scopeLabel: string;
  query: string;
}

function localDate(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function recentDays(days: number) {
  if (days === 0) return { days, start: "", end: "" };
  const start = new Date();
  const end = localDate(start);
  start.setDate(start.getDate() - days + 1);
  return { days, start: localDate(start), end };
}

// 用本地日历的下一天作为开区间右端点，兼容夏令时切换。
function midnight(date: string, nextDay = false) {
  const value = new Date(date + "T00:00:00");
  if (nextDay) value.setHours(24, 0, 0, 0);
  return value.getTime() / 1000;
}

type Result = { rows: AuthorStats[] } | { error: string };

function useStatistics({ api, branch, query }: Props, since: number | null, until: number | null, enabled: boolean) {
  const [result, setResult] = useState<Result | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setResult(null);
    if (!enabled) return;
    let active = true;
    let pending = false;
    const timer = window.setTimeout(async () => {
      pending = true;
      try {
        const rows = await api.commitStatistics(branch, query, since, until);
        if (active) setResult({ rows });
      } catch (error) {
        if (active) setResult({ error: error instanceof Error ? error.message : String(error) });
      } finally {
        pending = false;
      }
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (pending) void api.cancelCommitStatistics().catch(console.warn);
    };
  }, [api, branch, query, since, until, enabled, retry]);
  return { result, reload: () => setRetry(n => n + 1) };
}

function StatisticsPanel(props: Props) {
  const [range, setRange] = useState(() => recentDays(30));
  const all = range.days === 0;
  const since = all ? null : midnight(range.start);
  const until = all ? null : midnight(range.end, true);
  const invalid = !all && (!range.start || !range.end || !Number.isFinite(since) || !Number.isFinite(until))
    ? "请选择完整的起止日期"
    : since !== null && until !== null && since >= until ? "开始日期不能晚于结束日期" : "";
  const { result, reload } = useStatistics(props, since, until, !invalid);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-vsc-border-strong bg-vsc-editor px-5 py-3">
        <div className="flex gap-1" role="group" aria-label="时间范围">
          {[7, 30, 90, 0].map(days => (
            <button key={days} type="button" aria-pressed={days === range.days}
              className="cursor-pointer rounded-[3px] px-2.5 py-1 hover:bg-vsc-hover aria-pressed:bg-vsc-selection aria-pressed:text-white aria-pressed:ring-1 aria-pressed:ring-vsc-accent"
              onClick={() => setRange(recentDays(days))}>
              {days ? `近 ${days} 天` : "全部"}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(["start", "end"] as const).map(field => (
            <label key={field} className="flex items-center gap-2 text-vsc-fg-muted">
              {field === "start" ? "从" : "至"}
              <input type="date" aria-label={field === "start" ? "开始日期" : "结束日期"}
                className="rounded-[3px] border border-vsc-border-strong bg-vsc-input px-2 py-1 text-vsc-fg focus:border-vsc-link"
                value={range[field]}
                onChange={e => setRange({ ...range, days: -1, [field]: e.target.value })} />
            </label>
          ))}
        </div>
      </div>
      {invalid ? <p role="alert" className="p-10 text-center text-vsc-git-modified">{invalid}</p>
        : !result ? (
          <p role="status" className="flex items-center justify-center gap-2 py-20 text-vsc-fg-muted">
            <LoaderCircle size={16} className="motion-safe:animate-spin" />正在统计提交和变更行数…
          </p>
        ) : "error" in result ? (
          <p role="alert" className="break-words p-10 text-center text-vsc-git-conflict">
            {result.error} <button type="button" className="cursor-pointer text-vsc-link" onClick={reload}>重试</button>
          </p>
        ) : result.rows.length ? <AuthorBreakdown rows={result.rows} /> : (
          <p role="status" className="py-20 text-center text-vsc-fg-muted">没有匹配的提交，请调整日期、分支或关键词。</p>
        )}
      <footer className="border-t border-vsc-border-strong px-5 py-3 text-[11.5px] text-vsc-fg-muted">
        按本地提交时间统计，含起止当天。按作者邮箱归组，缺少邮箱时使用姓名。合并提交只计次数，二进制文件不计行数。
      </footer>
    </>
  );
}

export function CommitStatistics(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton tooltip="提交统计" icon={<ChartPie size={15} />} aria-haspopup="dialog"
        onClick={() => { dialog.current?.showModal(); setOpen(true); }} />
      <dialog ref={dialog} aria-labelledby="commit-statistics-title" onClose={() => setOpen(false)}
        onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}
        className="m-auto max-h-[90vh] w-[900px] max-w-[95vw] overflow-auto rounded-md border border-vsc-border-menu bg-vsc-elevated text-[12px] text-vsc-fg shadow-2xl backdrop:bg-black/55">
        <header className="flex items-center gap-4 px-5 py-4">
          <h2 id="commit-statistics-title" className="shrink-0 text-[15px] font-semibold text-white">提交统计</h2>
          <span className="flex min-w-0 items-center gap-1.5 text-vsc-fg-muted">
            <GitBranch size={13} className="shrink-0" />
            <span className="truncate" title={props.scopeLabel}>{props.scopeLabel}</span>
            {props.query && <span className="truncate" title={props.query}>· 筛选 “{props.query}”</span>}
          </span>
          <button type="button" aria-label="关闭提交统计" onClick={() => dialog.current?.close()}
            className="ml-auto cursor-pointer rounded p-1 hover:bg-vsc-active-inactive hover:text-white">
            <X size={16} />
          </button>
        </header>
        {open && <StatisticsPanel {...props} />}
      </dialog>
    </>
  );
}
