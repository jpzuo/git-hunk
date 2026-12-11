import { compareLines } from "./mergeDiff";

export interface MergeMarkerBlock {
  from: number; to: number; current: string; incoming: string; base: string | null;
}
interface Frame {
  from: number; width: number; currentFrom: number; currentTo: number | null;
  baseFrom: number | null; baseTo: number | null; incomingFrom: number | null;
}
/** Git permits a larger marker size, notably inside recursive merge ancestors. */
export function isMergeMarkerLine(line: string): boolean {
  return /^([<=>|])\1{6,}(?:[\t ]|$)/.test(line.replace(/\r?\n$/, ""));
}

/** Parse outer blocks with a stack so nested/diff3 markers cannot end their parent. */
export function parseMergeMarkers(text: string): MergeMarkerBlock[] {
  const blocks: MergeMarkerBlock[] = [], stack: Frame[] = [];
  let offset = 0;
  for (const raw of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const line = raw.replace(/\r?\n$/, "");
    const marker = /^([<=>|])\1{6,}(?=[\t ]|$)/.exec(line);
    if (marker) {
      const kind = marker[1], width = marker[0].length;
      if (kind === "<") stack.push({ from: offset, width, currentFrom: offset + raw.length, currentTo: null, baseFrom: null, baseTo: null, incomingFrom: null });
      else {
        const frame = stack[stack.length - 1];
        if (frame?.width === width) {
          if (kind === "|" && frame.currentTo === null) { frame.currentTo = offset; frame.baseFrom = offset + raw.length; }
          else if (kind === "=" && frame.incomingFrom === null) {
            if (frame.currentTo === null) frame.currentTo = offset;
            if (frame.baseFrom !== null) frame.baseTo = offset;
            frame.incomingFrom = offset + raw.length;
          } else if (kind === ">" && frame.incomingFrom !== null) {
            stack.pop();
            if (!stack.length) blocks.push({ from: frame.from, to: offset + raw.length,
              current: text.slice(frame.currentFrom, frame.currentTo!), incoming: text.slice(frame.incomingFrom, offset),
              base: frame.baseFrom === null ? null : text.slice(frame.baseFrom, frame.baseTo!) });
          }
        }
      }
    }
    offset += raw.length;
  }
  return blocks;
}

/** Never delete body text when recovering incomplete old drafts. */
export function stripMergeMarkerLines(text: string): string {
  return (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).filter(line => !isMergeMarkerLine(line)).join("");
}

/** A virtual ancestor may itself be conflicted. Use only its shared context. */
export function cleanMergeAncestor(text: string): string {
  const blocks = parseMergeMarkers(text);
  let result = "", cursor = 0;
  for (const block of blocks) {
    const current = cleanMergeAncestor(block.current).match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const incoming = cleanMergeAncestor(block.incoming).match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const mapping = compareLines(current, incoming);
    result += text.slice(cursor, block.from) + current.filter((_line, index) => mapping[index] >= 0).join("");
    cursor = block.to;
  }
  return stripMergeMarkerLines(result + text.slice(cursor));
}
