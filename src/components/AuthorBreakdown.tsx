import { useState } from "react";
import type { AuthorStats } from "../historyTypes";

const colors = ["#3794ff", "#e2c08d", "#73c991", "#c586c0", "#4ec9b0", "#ce9178", "#e46787"];
const otherColor = "#868e9a";
const count = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

function shareLabel(fraction: number) {
  if (fraction < 0.001) return "<0.1%";
  if (fraction > 0.999 && fraction < 1) return ">99.9%";
  return percent.format(fraction);
}

function LineCounts({ additions, deletions }: Pick<AuthorStats, "additions" | "deletions">) {
  const net = additions - deletions;
  return (
    <>
      <td className="text-vsc-git-added">+{count.format(additions)}</td>
      <td className="text-vsc-git-conflict">−{count.format(deletions)}</td>
      <td>{net > 0 ? "+" : ""}{count.format(net)}</td>
    </>
  );
}

export function AuthorBreakdown({ rows }: { rows: AuthorStats[] }) {
  const [active, setActive] = useState<number | null>(null);
  const totals = rows.reduce((sum, row) => ({
    commits: sum.commits + row.commits,
    additions: sum.additions + row.additions,
    deletions: sum.deletions + row.deletions,
  }), { commits: 0, additions: 0, deletions: 0 });

  const slices = rows.slice(0, colors.length).map(({ name, commits }) => ({ name, commits }));
  const rest = rows.slice(colors.length);
  if (rest.length) {
    slices.push({
      name: rest.length === 1 ? rest[0].name : `其他 ${rest.length} 人`,
      commits: rest.reduce((sum, row) => sum + row.commits, 0),
    });
  }
  const selected = active === null ? null : slices[active];
  let offset = 0;
  return (
    <div className="flex flex-col items-center gap-5 px-5 py-6 min-[800px]:flex-row">
      <figure className="flex shrink-0 flex-col items-center gap-3">
        <div className="relative size-[190px]">
          <svg viewBox="0 0 100 100" className="-rotate-90" role="img" aria-label="各作者提交次数占比"
            onMouseLeave={() => setActive(null)}>
            {slices.map(({ name, commits }, i) => {
              const share = commits / totals.commits * 100;
              const start = offset;
              offset += share;
              return (
                <circle key={i} cx="50" cy="50" r="40" pathLength="100" fill="none"
                  stroke={colors[i] ?? otherColor} strokeWidth={active === i ? 18 : 15}
                  strokeDasharray={`${share} ${100 - share}`} strokeDashoffset={-start}
                  opacity={active === null || active === i ? 1 : 0.4}
                  onMouseEnter={() => setActive(i)}>
                  <title>{name} · {count.format(commits)} 次 · {shareLabel(share / 100)}</title>
                </circle>
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="max-w-[105px] truncate text-vsc-fg-muted">{selected?.name ?? "总提交"}</span>
            <strong className="font-mono text-[24px] font-semibold text-white">{count.format(selected?.commits ?? totals.commits)}</strong>
            <span className="text-vsc-fg-muted">{selected ? shareLabel(selected.commits / totals.commits) : `${rows.length} 位作者`}</span>
          </div>
        </div>
        <figcaption className="text-vsc-fg-muted">
          提交占比{rest.length > 1 && ` · 灰色合并其余 ${rest.length} 人`}
        </figcaption>
      </figure>
      <div className="max-h-[48vh] w-full min-w-0 overflow-auto">
        <table aria-label="作者提交与行数明细" className="w-full whitespace-nowrap text-right font-mono [&_td]:px-2 [&_th]:px-2 [&_th]:py-2">
          <thead className="sticky top-0 bg-vsc-editor font-sans text-vsc-fg-muted [&_th]:font-normal">
            <tr>
              <th className="text-left">作者</th>
              <th>提交数</th><th>占比</th><th>新增行</th><th>删除行</th><th>净增行</th>
            </tr>
          </thead>
          <tbody onMouseLeave={() => setActive(null)}>
            {rows.map((row, i) => {
              const slice = Math.min(i, colors.length);
              return (
                <tr key={row.email || `name:${row.name}`} onMouseEnter={() => setActive(slice)}
                  className={`border-b border-vsc-border-strong ${active === slice ? "bg-vsc-active-inactive" : ""}`}>
                  <th scope="row" className="text-left font-sans font-normal">
                    <div className="flex items-center gap-2">
                      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: colors[i] ?? otherColor }} />
                      <div className="max-w-[175px]">
                        <div className="truncate text-white" title={row.name}>{row.name}</div>
                        {row.email && <div className="truncate text-[11px] text-vsc-fg-muted" title={row.email}>{row.email}</div>}
                      </div>
                    </div>
                  </th>
                  <td className="text-white">{count.format(row.commits)}</td>
                  <td className="text-vsc-fg-muted">{shareLabel(row.commits / totals.commits)}</td>
                  <LineCounts {...row} />
                </tr>
              );
            })}
          </tbody>
          <tfoot className="sticky bottom-0 bg-vsc-editor font-semibold">
            <tr>
              <th className="text-left font-sans">合计</th>
              <td>{count.format(totals.commits)}</td><td>100%</td>
              <LineCounts {...totals} />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
