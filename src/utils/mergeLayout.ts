import { fragmentRanges, type MergeFragment } from "./mergeDisplay";

export type MergeSide = "ours" | "result" | "theirs";
export interface LineRange { from: number; to: number }
export interface MergeBlock {
  ours: LineRange; result: LineRange; theirs: LineRange;
  changed: { ours: boolean; theirs: boolean };
}
/** Correspondence only. Each editor lays out its own text without alignment padding. */
export interface MergeLayout { blocks: MergeBlock[] }
export const MERGE_LINE_HEIGHT = 22;
export type MergeScrollRegion = Record<MergeSide, LineRange>;
export interface MergeScrollAnchor { origin: MergeSide; line: number; fraction: number; region?: MergeScrollRegion; progress?: number }

/** Shared context gives collapsed ranges scroll distance, without inserting editor rows. */
export function buildMergeScrollRegions(layout: MergeLayout, contextLines: number): MergeScrollRegion[] {
  const sides = ["ours", "result", "theirs"] as const;
  const context = Math.max(1, Math.ceil(contextLines));
  const regions: MergeScrollRegion[] = [];
  for (const block of layout.blocks) {
    const region = Object.fromEntries(sides.map(side => [side, { from: Math.max(0, block[side].from - context), to: block[side].to + context }])) as MergeScrollRegion;
    const previous = regions[regions.length - 1];
    if (previous && sides.some(side => region[side].from <= previous[side].to)) {
      for (const side of sides) previous[side].to = Math.max(previous[side].to, region[side].to);
    } else regions.push(region);
  }
  return regions;
}

/** Keep source coordinates until the destination is known; do not round via result. */
export function mergeScrollTarget(layout: MergeLayout, anchor: MergeScrollAnchor, side: MergeSide): { from: number; to: number; progress: number } {
  if (anchor.region && anchor.progress !== undefined) return { ...anchor.region[side], progress: Math.max(0, Math.min(1, anchor.progress)) };
  let delta = 0;
  for (const change of layout.blocks) {
    if (change[anchor.origin].to > anchor.line) break;
    delta = change[side].to - change[anchor.origin].to;
  }
  const from = Math.max(0, anchor.line + delta);
  return { from, to: from + 1, progress: Math.max(0, Math.min(1, anchor.fraction)) };
}

/** Map a logical line through shared anchors, interpolating only inside a change. */
export function mapMergeLine(layout: MergeLayout, from: MergeSide, to: MergeSide, line: number): number {
  if (from === to) return line;
  let delta = 0;
  for (const block of layout.blocks) {
    const source = block[from], target = block[to];
    if (line < source.from) return line + delta;
    if (line < source.to) return target.from + Math.min(Math.max(0, target.to - target.from - 1), (line - source.from) * (target.to - target.from) / Math.max(1, source.to - source.from));
    delta = target.to - source.to;
  }
  return line + delta;
}

export function buildMergeLayout(ours: string, result: string, theirs: string, fragments?: MergeFragment[]): MergeLayout {
  const lines = { ours: ours.replace(/\r\n/g, "\n").split("\n"), result: result.replace(/\r\n/g, "\n").split("\n"), theirs: theirs.replace(/\r\n/g, "\n").split("\n") };
  const ranges = fragments ?? fragmentRanges(lines.ours, lines.result, lines.theirs);
  return { blocks: ranges.map(ranges => {
    const content = (side: MergeSide) => lines[side].slice(ranges[side].from, ranges[side].to).join("\n");
    const changed = (side: "ours" | "theirs") => ranges[side].to - ranges[side].from !== ranges.result.to - ranges.result.from || content(side) !== content("result");
    return { ours: ranges.ours, result: ranges.result, theirs: ranges.theirs, changed: { ours: changed("ours"), theirs: changed("theirs") } };
  }) };
}
