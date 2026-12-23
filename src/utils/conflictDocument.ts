import { compareLines } from "./mergeDiff";

export interface ConflictOffsetRange { from: number; to: number }
export interface ConflictDocumentBlock {
  index: number;
  from: number; to: number;
  openLine: number;
  baseLine: number | null;
  separatorLine: number;
  closeLine: number;
  oursStartLine: number; oursEndLine: number;
  theirsStartLine: number; theirsEndLine: number;
  baseStartLine: number | null; baseEndLine: number | null;
  ours: string; theirs: string; base: string | null;
  oursLines: number; theirsLines: number;
  changed: { ours: number[]; theirs: number[] };
  markerSpans: { open: ConflictOffsetRange; base: ConflictOffsetRange | null; separator: ConflictOffsetRange; close: ConflictOffsetRange };
}
export interface ConflictDocument { blocks: ConflictDocumentBlock[]; hasMarkers: boolean; incomplete: boolean }
export interface ConflictBlockSummary { index: number; openLine: number; oursLines: number; theirsLines: number }
export interface ConflictSummary { blocks: ConflictBlockSummary[]; count: number; incomplete: boolean; hasMarkers: boolean; activeIndex: number }
export type ConflictBlockAction = "ours" | "theirs" | "both";

interface DocumentLine {
  /** Offset of the first character of the line. */
  from: number;
  /** Offset just past the line, including its newline if present. */
  to: number;
  /** Line text without its line ending. */
  text: string;
}

interface Frame {
  width: number;
  openLine: number;
  baseLine: number | null;
  separatorLine: number | null;
  closeLine: number | null;
}

const LINE_PATTERN = /[^\n]*\n|[^\n]+$/g;
const MARKER_PATTERN = /^([<=>|])\1{6,}(?=[\t ]|$)/;

function splitLines(text: string): string[] {
  return text.match(LINE_PATTERN) ?? [];
}

/** Split into lines while retaining the original offsets (CRLF aware). */
function documentLines(text: string): DocumentLine[] {
  const lines: DocumentLine[] = [];
  let offset = 0;
  for (const raw of splitLines(text)) {
    lines.push({ from: offset, to: offset + raw.length, text: raw.replace(/\r?\n$/, "") });
    offset += raw.length;
  }
  return lines;
}

function markerOf(line: string): { kind: string; width: number } | null {
  const match = MARKER_PATTERN.exec(line);
  return match ? { kind: match[1], width: match[0].length } : null;
}

const normalizeNewlines = (text: string) => text.replace(/\r\n/g, "\n");

function lineRange(startLine: number, endLine: number) {
  // Empty content still reports a start line; its inclusive end is start - 1.
  return endLine < startLine ? startLine - 1 : endLine;
}

function buildBlock(
  text: string,
  lines: DocumentLine[],
  frame: Frame,
  index: number,
): ConflictDocumentBlock {
  const open = frame.openLine;
  const base = frame.baseLine;
  const separator = frame.separatorLine!;
  const close = frame.closeLine!;
  const oursMarker = base ?? separator;
  const ours = normalizeNewlines(text.slice(lines[open].to, lines[oursMarker].from));
  const theirs = normalizeNewlines(text.slice(lines[separator].to, lines[close].from));
  const baseText = base === null ? null : normalizeNewlines(text.slice(lines[base].to, lines[separator].from));
  const oursContentLines = splitLines(ours);
  const theirsContentLines = splitLines(theirs);
  const mapping = compareLines(oursContentLines, theirsContentLines);
  const oursStartLine = open + 2;
  const separatorLine = separator + 1;
  const closeLine = close + 1;
  const theirsStartLine = separatorLine + 1;
  const matchedTheirs = new Set<number>();
  for (const target of mapping) if (target >= 0) matchedTheirs.add(target);
  const changed = {
    ours: mapping.flatMap((target, line) => target < 0 ? [oursStartLine + line] : []),
    theirs: theirsContentLines.flatMap((_line, line) => matchedTheirs.has(line) ? [] : [theirsStartLine + line]),
  };
  const lineSpan = (line: number): ConflictOffsetRange => ({ from: lines[line].from, to: lines[line].to });
  return {
    index,
    from: lines[open].from,
    to: lines[close].to,
    openLine: open + 1,
    baseLine: base === null ? null : base + 1,
    separatorLine,
    closeLine,
    oursStartLine,
    oursEndLine: lineRange(oursStartLine, oursMarker),
    theirsStartLine,
    theirsEndLine: lineRange(theirsStartLine, closeLine - 1),
    baseStartLine: base === null ? null : base + 2,
    baseEndLine: base === null ? null : lineRange(base + 2, separatorLine - 1),
    ours,
    theirs,
    base: baseText,
    oursLines: oursContentLines.length,
    theirsLines: theirsContentLines.length,
    changed,
    markerSpans: {
      open: lineSpan(open),
      base: base === null ? null : lineSpan(base),
      separator: lineSpan(separator),
      close: lineSpan(close),
    },
  };
}

/**
 * Parse complete top-level conflict blocks. A stack keeps nested diff3/recursive
 * conflict markers inside a section from terminating the outer block, and marker
 * widths must match so unrelated marker-like lines cannot close a frame.
 */
export function parseConflictDocument(text: string): ConflictDocument {
  const lines = documentLines(text);
  const frames: Frame[] = [];
  const candidates: ConflictDocumentBlock[] = [];
  const markerLines = new Set<number>();

  lines.forEach((line, lineIndex) => {
    const marker = markerOf(line.text);
    if (!marker) return;
    markerLines.add(lineIndex);
    if (marker.kind === "<") {
      frames.push({ width: marker.width, openLine: lineIndex, baseLine: null, separatorLine: null, closeLine: null });
      return;
    }
    const frame = frames[frames.length - 1];
    if (!frame || frame.width !== marker.width) return;
    if (marker.kind === "|") {
      if (frame.baseLine === null && frame.separatorLine === null) frame.baseLine = lineIndex;
    } else if (marker.kind === "=") {
      if (frame.separatorLine === null) frame.separatorLine = lineIndex;
    } else if (marker.kind === ">") {
      if (frame.separatorLine === null) return;
      frame.closeLine = lineIndex;
      frames.pop();
      candidates.push(buildBlock(text, lines, frame, 0));
    }
  });

  // Well-formed nested blocks are contained by their outer block. If an outer
  // frame never closes, keep the complete blocks it wrapped (in document order)
  // so one broken block does not hide valid siblings after it.
  const blocks: ConflictDocumentBlock[] = [];
  const sorted = [...candidates].sort((a, b) => a.from - b.from || b.to - a.to);
  for (const candidate of sorted) {
    if (blocks.some(parent => candidate.from >= parent.from && candidate.to <= parent.to)) continue;
    candidate.index = blocks.length;
    blocks.push(candidate);
  }

  // Marker lines inside a complete outer block (including recursive/diff3 nested
  // conflicts) are content of that block, not stray markers.
  const incomplete = [...markerLines].some(lineIndex => {
    const line = lines[lineIndex];
    return !blocks.some(block => line.from >= block.from && line.to <= block.to);
  });
  return { blocks, hasMarkers: markerLines.size > 0, incomplete };
}

/** Resolve one parsed block in place by replacing its whole marker range. */
export function resolveConflictBlock(text: string, block: ConflictDocumentBlock, action: ConflictBlockAction): string {
  if (!block || !Number.isSafeInteger(block.from) || !Number.isSafeInteger(block.to) ||
    block.from < 0 || block.to < block.from || block.to > text.length) return text;
  let replacement: string;
  if (action === "ours") replacement = block.ours;
  else if (action === "theirs") replacement = block.theirs;
  else if (action === "both") replacement = mergeBothText(block.ours, block.theirs);
  else return text;
  return text.slice(0, block.from) + replacement + text.slice(block.to);
}

/** Append two sides while keeping shared leading/trailing lines only once. */
export function mergeBothText(ours: string, theirs: string): string {
  const left = splitLines(ours), right = splitLines(theirs);
  let start = 0, end = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  while (end < left.length - start && end < right.length - start && left[left.length - end - 1] === right[right.length - end - 1]) end++;
  const leftPart = left.slice(start, left.length - end).join(""), rightPart = right.slice(start, right.length - end).join("");
  const separator = leftPart && rightPart && !leftPart.endsWith("\n") ? "\n" : "";
  return left.slice(0, start).join("") + leftPart + separator + rightPart + left.slice(left.length - end).join("");
}

export function summarizeConflictDocument(doc: ConflictDocument, activeIndex: number): ConflictSummary {
  return {
    blocks: doc.blocks.map((block): ConflictBlockSummary => ({
      index: block.index,
      openLine: block.openLine,
      oursLines: block.oursLines,
      theirsLines: block.theirsLines,
    })),
    count: doc.blocks.length,
    incomplete: doc.incomplete,
    hasMarkers: doc.hasMarkers,
    activeIndex,
  };
}
