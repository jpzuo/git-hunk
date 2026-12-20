import type { AuthorStats } from "../historyTypes";
import { LoaderCircle } from "lucide-react";

const baseColors = ["#8ac8a6", "#e2c08d", "#73c991", "#c586c0", "#4ec9b0", "#ce9178", "#e46787"];
const count = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
function authorKey(row: AuthorStats) { return row.email || `name:${row.name}`; }
function colorFor(row: AuthorStats) {
  let hash = 2166136261;
  for (const character of authorKey(row)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  const normalized = hash >>> 0;
  if (normalized % 3 === 0) return baseColors[normalized % baseColors.length];
  const hue = normalized % 360;
  return `hsl(${hue} 60% 65%)`;
}
function shareLabel(value: number, total: number) {
  const share = total ? value / total : 0;
  return share > 0 && share < 0.0001 ? "<0.01%" : percent.format(share);
}

type Measure = "changes" | "additions" | "deletions";
interface ChartProps { title: string; rows: AuthorStats[]; value: (row: AuthorStats) => number; total: number; active: string | null; onActive: (key: string | null) => void; empty: string }
function Donut({ title, rows, value, total, active, onActive, empty }: ChartProps) {
  const slices = rows.map((row, index) => ({ row, index, value: value(row) })).filter(slice => slice.value > 0);
  const selected = active ? slices.find(slice => authorKey(slice.row) === active) : undefined;
  let offset = 0;
  return <figure aria-label={title} className="flex h-[172px] w-[172px] shrink-0 items-center justify-center">
    <div className="relative size-[172px]">
      <svg viewBox="0 0 100 100" className="-rotate-90" role="group" aria-label={title} onMouseLeave={() => onActive(null)}>
        {total > 0 && slices.map(({row, value: amount}) => {
          const share = amount / total * 100; const start = offset; offset += share;
          const key = authorKey(row);
          return <circle key={key} cx="50" cy="50" r="40" pathLength="100" fill="none"
            stroke={colorFor(row)} strokeWidth={active === key ? 19 : 16}
            strokeDasharray={`${share} ${100-share}`} strokeDashoffset={-start}
            opacity={active === null || active === key ? 1 : 0.35} tabIndex={0} role="button"
            aria-label={`${row.name} · ${count.format(amount)} · ${shareLabel(amount,total)}`}
            onMouseEnter={() => onActive(key)} onFocus={() => onActive(key)} onBlur={() => onActive(null)}>
            <title>{row.name} · {count.format(amount)} · {shareLabel(amount,total)}</title>
          </circle>;
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="max-w-[125px] truncate text-vsc-fg-muted">{selected?.row.name ?? (total ? "合计" : "")}</span>
        <strong className="font-mono text-[21px] font-semibold text-white">{total ? count.format(selected?.value ?? total) : "—"}</strong>
        <span className="text-vsc-fg-muted">{total ? selected ? shareLabel(selected.value,total) : `${rows.length} 位作者` : empty}</span>
      </div>
    </div>
  </figure>;
}

function LineCounts({ additions, deletions }: Pick<AuthorStats, "additions" | "deletions">) {
  const net = additions - deletions;
  return <><td className="text-vsc-git-added">+{count.format(additions)}</td><td className="text-vsc-git-conflict">−{count.format(deletions)}</td><td>{net > 0 ? "+" : ""}{count.format(net)}</td></>;
}

export function AuthorBreakdown({ rows, ready, active, onActive, measure, onMeasure, onRetry, error }: {
  rows: AuthorStats[]; ready: boolean; active: string | null; onActive: (key: string | null) => void;
  measure: Measure; onMeasure: (measure: Measure) => void;
  onRetry?: () => void; error?: string | null;
}) {
  const totals = rows.reduce((sum, row) => ({commits: sum.commits + row.commits, additions: sum.additions + row.additions, deletions: sum.deletions + row.deletions}), {commits: 0, additions: 0, deletions: 0});
  const lineTotal = measure === "changes" ? totals.additions + totals.deletions : measure === "additions" ? totals.additions : totals.deletions;
  const value = (row: AuthorStats) => measure === "changes" ? row.additions + row.deletions : measure === "additions" ? row.additions : row.deletions;
  const shownTotals = totals;
  return <div className="flex min-h-0 flex-col gap-3 px-5 py-4">
    <div className="flex flex-wrap items-start justify-center gap-x-8 gap-y-4">
      <section className="flex min-w-0 flex-col items-center gap-2">
        <div className="flex h-8 items-center justify-center"><h3 className="m-0 text-[12px] font-medium text-white">提交次数占比</h3></div>
        <Donut title="提交次数占比" rows={rows} value={row => row.commits} total={totals.commits} active={active} onActive={onActive} empty="暂无提交次数" />
      </section>
      <section className="flex min-w-0 flex-col items-center gap-2">
        <div className="flex h-8 items-center gap-3"><h3 className="m-0 text-[12px] font-medium text-white">行数占比</h3>
          {!ready && <span role="status" className="inline-flex items-center gap-1 text-[11px] font-normal text-vsc-fg-muted"><LoaderCircle size={12} className="motion-safe:animate-spin"/>统计中</span>}
          <div role="group" aria-label="行数占比类型" className="flex rounded-xl bg-vsc-input p-1">
            {([["changes","变更"],["additions","新增"],["deletions","删除"]] as const).map(([key,label]) => <button key={key} type="button" aria-pressed={measure===key} onClick={() => onMeasure(key)} className="cursor-pointer rounded-lg px-2 py-0.5 transition-colors aria-pressed:bg-vsc-selection aria-pressed:text-[#f4f6f8] text-vsc-fg-muted">{label}</button>)}
          </div>
        </div>
        {ready ? <Donut title={measure === "changes" ? "新增＋删除行数占比" : measure === "additions" ? "新增行数占比" : "删除行数占比"} rows={rows} value={value} total={lineTotal} active={active} onActive={onActive} empty={measure === "changes" ? "暂无变更行数" : measure === "additions" ? "暂无新增行数" : "暂无删除行数"} />
          : <div aria-hidden="true" className="size-[172px] rounded-full border-[16px] border-vsc-border-strong opacity-40"/>}
      </section>
    </div>
    {error && <p role="alert" className="m-0 text-center text-vsc-git-conflict">{error} {onRetry && <button type="button" className="cursor-pointer text-vsc-link" onClick={onRetry}>重试行数统计</button>}</p>}
    <div className="max-h-[40vh] w-full min-w-0 overflow-auto rounded-xl bg-vsc-editor/70">
      <table aria-label="作者提交与行数明细" className="w-full whitespace-nowrap text-right font-mono [&_td]:px-2 [&_th]:px-2 [&_th]:py-2">
        <thead className="sticky top-0 bg-vsc-editor font-sans text-vsc-fg-muted [&_th]:border-b [&_th]:border-white/10 [&_th]:font-normal"><tr><th className="text-left">作者</th><th>提交数</th><th>提交占比</th><th>{measure === "changes" ? "变更占比" : measure === "additions" ? "新增占比" : "删除占比"}</th><th>新增行</th><th>删除行</th><th>净增行</th></tr></thead>
        <tbody>{rows.map(row => {const key=authorKey(row); const rowValue=value(row); return <tr key={key} onMouseEnter={() => onActive(key)} onMouseLeave={() => onActive(null)} className={`transition-colors ${active===key?"bg-vsc-selection":""}`}>
          <th scope="row" className="text-left font-sans font-normal"><div className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:colorFor(row)}}/><div className="max-w-[175px]"><div className="truncate text-white" title={row.name}>{row.name}</div>{row.email&&<div className="truncate text-[11px] text-vsc-fg-muted" title={row.email}>{row.email}</div>}</div></div></th>
          <td className="text-white">{count.format(row.commits)}</td><td className="text-vsc-fg-muted">{shareLabel(row.commits,totals.commits)}</td><td className="text-vsc-fg-muted">{!ready?"—":lineTotal?shareLabel(rowValue,lineTotal):"—"}</td><LineCounts {...row}/>
        </tr>;})}</tbody>
        <tfoot className="sticky bottom-0 bg-vsc-editor font-semibold [&_td]:border-t [&_td]:border-white/10 [&_th]:border-t [&_th]:border-white/10"><tr><th className="text-left font-sans">合计</th><td>{count.format(totals.commits)}</td><td>100%</td><td>{!ready?"—":lineTotal?"100%":"—"}</td><LineCounts {...shownTotals}/></tr></tfoot>
      </table>
    </div>
  </div>;
}
