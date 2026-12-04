import { compareText } from "./mergeDiff";

export type MergeSide = "ours" | "result" | "theirs";
export interface LineRange { from: number; to: number }
interface Change { source: LineRange; result: LineRange }
export interface MergeBlock {
  ours: LineRange; result: LineRange; theirs: LineRange;
  row: number; height: number;
  changed: { ours: boolean; theirs: boolean };
}
export interface MergeLayout {
  blocks: MergeBlock[];
  spacers: Record<MergeSide, { before: number; rows: number }[]>;
  rows: number;
}
export const MERGE_LINE_HEIGHT = 20;

function changes(source: string, result: string): Change[] {
  const mapping = compareText(source, result);
  const output: Change[] = [];
  let a = 0, b = 0;
  const append = (nextA: number, nextB: number) => {
    if (nextA > a || nextB > b) output.push({ source: { from: a, to: nextA }, result: { from: b, to: nextB } });
  };
  mapping.forEach((match, index) => {
    if (match < 0) return;
    append(index, match); a = index + 1; b = match + 1;
  });
  append(mapping.length, result.split("\n").length);
  return output;
}

/** All three panes share block boundaries and a single visual row coordinate system. */
export function buildMergeLayout(ours: string, result: string, theirs: string): MergeLayout {
  [ours, result, theirs] = [ours, result, theirs].map(text => text.replace(/\r\n/g, "\n"));
  const left = changes(ours, result), right = changes(theirs, result);
  const lines = { ours: ours.split("\n"), result: result.split("\n"), theirs: theirs.split("\n") };
  const groups: LineRange[] = [];
  for (const range of [...left, ...right].map(change => change.result).sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = groups[groups.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else groups.push({ ...range });
  }
  const sourceRange = (group: LineRange, edits: Change[]): LineRange => {
    let delta = 0;
    for (const edit of edits) {
      if (edit.result.to < group.from || (edit.result.to === group.from && edit.result.from < group.from)) {
        delta += edit.source.to - edit.source.from - (edit.result.to - edit.result.from);
      }
    }
    const from = group.from + delta;
    let length = group.to - group.from;
    for (const edit of edits) {
      if (edit.result.from >= group.from && edit.result.to <= group.to) length += edit.source.to - edit.source.from - (edit.result.to - edit.result.from);
    }
    return { from, to: from + length };
  };
  const spacers: MergeLayout["spacers"] = { ours: [], result: [], theirs: [] };
  let row = 0, cursor = 0;
  const blocks = groups.map(group => {
    row += group.from - cursor;
    const ranges = { ours: sourceRange(group, left), result: group, theirs: sourceRange(group, right) };
    const height = Math.max(...Object.values(ranges).map(range => range.to - range.from));
    const content = (side: MergeSide) => lines[side].slice(ranges[side].from, ranges[side].to).join("\n");
    const changed = (side: "ours" | "theirs") => ranges[side].to - ranges[side].from !== group.to - group.from || content(side) !== content("result");
    const block = { ...ranges, row, height, changed: { ours: changed("ours"), theirs: changed("theirs") } };
    for (const side of ["ours", "result", "theirs"] as const) {
      const range = ranges[side];
      const missing = height - (range.to - range.from);
      if (missing) spacers[side].push({ before: range.to, rows: missing });
    }
    row += height; cursor = group.to;
    return block;
  });
  return { blocks, spacers, rows: row + result.split("\n").length - cursor };
}
