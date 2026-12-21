import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MergeLayout, MergeSide } from "../utils/mergeLayout";
import type { MergeChoice } from "../utils/mergeModel";
import type { MergeFragment } from "../utils/mergeDisplay";
import { mergeColors } from "../utils/mergeAppearance";
import type { MergeMetrics } from "./MergeCodePane";
import { projectMergeRange, shouldConnectMergeRanges } from "../utils/mergeGeometry";

/** Project a coherent document-coordinate snapshot into this connector viewport. */
export function MergeConnector({ fragments, layout, metrics, side, locked, onChoose }: {
  fragments: MergeFragment[]; layout: MergeLayout; metrics: Partial<Record<MergeSide, MergeMetrics>>;
  side: "ours" | "theirs"; locked: boolean;
  onChoose: (index: number, choice: MergeChoice) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const gradientPrefix = useId().replace(/:/g, "");
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(entries => setHeight(entries[0].contentRect.height));
    observer.observe(host.current); return () => observer.disconnect();
  }, []);
  const source = metrics[side], result = metrics.result;
  const current = source?.fragments === fragments && result?.fragments === fragments && source.layout === layout && result.layout === layout && source.frame === result.frame;
  const candidates = current ? fragments.flatMap(fragment => {
    if (!fragment.pending || !fragment.painted[side] || fragment.changeIndex === null) return [];
    const a = source.geometry.find(range => range.id === fragment.id), b = result.geometry.find(range => range.id === fragment.id);
    if (!a || !b) return [];
    return [{ fragment, source: projectMergeRange(a, source.documentOffset, height), result: projectMergeRange(b, result.documentOffset, height) }];
  }) : [];
  const visible = candidates.filter(item => shouldConnectMergeRanges(item.source, item.result));
  const groups = new Map<number, typeof candidates>();
  for (const item of candidates) {
    if (item.source.visibility !== "visible") continue;
    const index = item.fragment.changeIndex!;
    const group = groups.get(index) ?? []; group.push(item); groups.set(index, group);
  }
  return <div ref={host} className="relative min-h-0 flex-1 overflow-hidden bg-[#1e2226]" aria-label={side === "ours" ? "本地差异连接带" : "传入差异连接带"}>
    <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {visible.map(({ fragment, source, result }) => {
        const left = side === "ours" ? source : result, right = side === "ours" ? result : source;
        const color = mergeColors[fragment.kind];
        const leftEmpty = left.empty, rightEmpty = right.empty;
        const gradient = gradientPrefix + "-" + fragment.id;
        // Match the editor boundary without adding document height.
        const leftBottom = left.bottom;
        const rightBottom = right.bottom;
        return <g key={fragment.id} data-merge-fragment={fragment.id} data-merge-change={fragment.changeIndex} data-merge-frame={metrics[side]?.frame} data-source-visibility={source.visibility} data-result-visibility={result.visibility}>
          <path d={"M 0 " + left.top + " C 18 " + left.top + " 18 " + right.top + " 36 " + right.top + " L 36 " + rightBottom + " C 18 " + rightBottom + " 18 " + leftBottom + " 0 " + leftBottom + " Z"} fill={leftEmpty || rightEmpty ? "url(#" + gradient + ")" : color.background} />
          {(leftEmpty || rightEmpty) && <defs><linearGradient id={gradient} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor={leftEmpty ? color.border : color.background} stopOpacity={leftEmpty ? 0.75 : 1} />
            <stop offset="1" stopColor={rightEmpty ? color.border : color.background} stopOpacity={rightEmpty ? 0.75 : 1} />
          </linearGradient></defs>}
        </g>;
      })}
    </svg>
    {[...groups].map(([index, items]) => {
      const { fragment } = items[0];
      const first = items[0].source.top, last = items[items.length - 1].source.bottom;
      const top = Math.max(0, Math.min(first, height - 22));
      if (last < 0 || first > height) return null;
      const title = side === "ours" ? "本地" : "传入";
      const prefix = (fragment.kind === "conflict" ? "冲突 " : "更改 ") + (index + 1) + "：";
      const button = "inline-flex h-[22px] w-[18px] shrink-0 items-center justify-center rounded-lg text-[#a8abb3] transition-colors hover:bg-white/10 hover:text-[#f4f6f8] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#3f8f68] disabled:opacity-35";
      const accept = <button type="button" className={button} disabled={locked} title={"接受" + title + "更改"} aria-label={prefix + "接受" + title} onClick={() => onChoose(index, side)}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={side === "ours" ? "m4 4 4 4-4 4m5-8 4 4-4 4" : "m12 4-4 4 4 4M7 4 3 8l4 4"} /></svg>
      </button>;
      const opposite = side === "ours" ? "theirs" : "ours";
      const oppositeChanged = fragments.some(part => part.changeIndex === index && part.painted[opposite]);
      const ignore = <button type="button" className={button} disabled={locked} title={"忽略" + title + "更改"} aria-label={prefix + "忽略" + title} onClick={() => onChoose(index, oppositeChanged ? opposite : "base")}>
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>
      </button>;
      return <div key={index} className="absolute left-0 flex w-full items-center" style={{ top }}>{side === "ours" ? <>{ignore}{accept}</> : <>{accept}{ignore}</>}</div>;
    })}
  </div>;
}
