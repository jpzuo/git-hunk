import { presentableDiff } from "@codemirror/merge";
import { compareLines } from "./mergeDiff";
import { mergeChangeKind, type MergeChangeKind } from "./mergeAppearance";
import type { MergeModel, MergeSession, TextRange } from "./mergeModel";
import type { LineRange, MergeSide } from "./mergeLayout";

const sides = ["ours", "result", "theirs"] as const;
type Ranges = Record<MergeSide, LineRange>;
export interface MergeFragment extends Ranges {
  id: number;
  changeIndex: number | null;
  pending: boolean;
  kind: MergeChangeKind;
  painted: Record<MergeSide, boolean>;
  offsets: Record<MergeSide, TextRange>;
  words: Record<MergeSide, TextRange[]>;
}

function edits(a: string[], b: string[]) {
  const output: { source: LineRange; result: LineRange }[] = [];
  let fromA = 0, fromB = 0;
  for (const [toA, toB] of [...compareLines(a, b).flatMap((match, index) => match < 0 ? [] : [[index, match]]), [a.length, b.length]]) {
    if (toA > fromA || toB > fromB) output.push({ source: { from: fromA, to: toA }, result: { from: fromB, to: toB } });
    fromA = toA + 1; fromB = toB + 1;
  }
  return output;
}

/** Shared unchanged lines split ribbons even inside a single Git conflict. */
export function fragmentRanges(ours: string[], result: string[], theirs: string[]): Ranges[] {
  const left = edits(ours, result), right = edits(theirs, result);
  const groups: LineRange[] = [];
  for (const range of [...left, ...right].map(edit => edit.result).sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = groups[groups.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else groups.push({ ...range });
  }
  const project = (group: LineRange, changes: typeof left) => {
    let from = group.from, length = group.to - group.from;
    for (const edit of changes) {
      const delta = edit.source.to - edit.source.from - (edit.result.to - edit.result.from);
      if (edit.result.to < group.from || (edit.result.to === group.from && edit.result.from < group.from)) from += delta;
      else if (edit.result.from >= group.from && edit.result.to <= group.to) length += delta;
    }
    return { from, to: from + length };
  };
  return groups.map(group => ({ ours: project(group, left), result: group, theirs: project(group, right) }));
}

/** Presentation only: never changes merge choices, editable ranges or saved drafts. */
export function buildMergeDisplay(model: MergeModel, session: MergeSession, ours: string, theirs: string): MergeFragment[] {
  const texts = { ours: ours.replace(/\r\n/g, "\n"), result: session.text, theirs: theirs.replace(/\r\n/g, "\n") };
  const lines = { ours: texts.ours.split("\n"), result: texts.result.split("\n"), theirs: texts.theirs.split("\n") };
  const offsets = Object.fromEntries(sides.map(side => {
    let at = 0;
    return [side, [...lines[side].map(line => { const start = at; at += line.length + 1; return start; }), texts[side].length]];
  })) as Record<MergeSide, number[]>;
  const resultLineAt = (position: number) => {
    let low = 0, high = lines.result.length;
    while (low + 1 < high) { const mid = (low + high) >> 1; if (offsets.result[mid] <= position) low = mid; else high = mid; }
    return low;
  };
  const output: MergeFragment[] = [];
  const cursor = { ours: 0, result: 0, theirs: 0 };
  const append = (ends: Record<MergeSide, number>, changeIndex: number | null) => {
    const starts = { ...cursor };
    const chunks = Object.fromEntries(sides.map(side => [side, lines[side].slice(starts[side], ends[side])])) as Record<MergeSide, string[]>;
    for (const local of fragmentRanges(chunks.ours, chunks.result, chunks.theirs)) {
      const change = changeIndex === null ? null : model.changes[changeIndex];
      const pending = changeIndex !== null && ["pending", "edited"].includes(session.choices[changeIndex]);
      const ranges = Object.fromEntries(sides.map(side => [side, { from: starts[side] + local[side].from, to: starts[side] + local[side].to }])) as Ranges;
      const content = (side: MergeSide) => chunks[side].slice(local[side].from, local[side].to).join("\n");
      // A logical conflict can include context changed by only one side. Do not
      // give the other side controls or an empty boundary for that fragment.
      const resultContent = content("result");
      const oursChanged = !!change?.oursChanged && content("ours") !== resultContent;
      const theirsChanged = !!change?.theirsChanged && content("theirs") !== resultContent;
      const painted = { ours: pending && oursChanged, result: pending && (oursChanged || theirsChanged), theirs: pending && theirsChanged };
      const absolute = Object.fromEntries(sides.map(side => [side, { from: offsets[side][ranges[side].from], to: offsets[side][ranges[side].to] }])) as Record<MergeSide, TextRange>;
      const words = Object.fromEntries(sides.map(side => {
        if (!painted[side] || !change?.baseText) return [side, []];
        const own = content(side);
        const peers = side === "result" ? (["ours", "theirs"] as const).filter(peer => painted[peer]) : ["result" as const];
        let comparisons = peers.map(content).filter(peer => peer !== own);
        if (!comparisons.length && side !== "result") comparisons = [content(side === "ours" ? "theirs" : "ours")].filter(peer => peer !== own);
        const spans = comparisons.flatMap(peer => presentableDiff(peer, own, { scanLimit: 2000, timeout: 20 })
          .filter(diff => diff.toB > diff.fromB).map(diff => ({ from: absolute[side].from + diff.fromB, to: absolute[side].from + diff.toB })))
          .sort((a, b) => a.from - b.from);
        const merged: TextRange[] = [];
        for (const span of spans) { const last = merged[merged.length - 1]; if (last && span.from <= last.to) last.to = Math.max(last.to, span.to); else merged.push({ ...span }); }
        return [side, merged];
      })) as Record<MergeSide, TextRange[]>;
      output.push({ ...ranges, id: output.length, changeIndex, pending, kind: change ? mergeChangeKind(change) : "modified", painted, offsets: absolute, words });
    }
    Object.assign(cursor, ends);
  };
  for (const change of model.changes) {
    const range = session.ranges[change.index];
    if (!range) continue;
    const from = Math.max(cursor.result, resultLineAt(range.from));
    const to = range.to > range.from ? Math.max(from, resultLineAt(range.to - 1) + 1) : from;
    append({ ours: Math.max(cursor.ours, change.ours.from), result: from, theirs: Math.max(cursor.theirs, change.theirs.from) }, null);
    append({ ours: change.ours.to, result: to, theirs: change.theirs.to }, change.index);
  }
  append({ ours: lines.ours.length, result: lines.result.length, theirs: lines.theirs.length }, null);
  return output;
}
