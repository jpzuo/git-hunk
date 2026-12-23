import type { Hunk } from "../types";
import {
  MERGE_BOUNDARY_HEIGHT,
  projectMergeRange,
  shouldConnectMergeRanges,
  type MergeGeometry,
  type MergeScreenRange,
} from "./mergeGeometry";

/** Width reserved between the two versions for the workdir hunk actions. */
export const HUNK_RAIL_WIDTH = 36;
/** Height of one hunk's pair of icon buttons, matching the workspace diff controls. */
export const HUNK_RAIL_CONTROL_HEIGHT = 22;
/** A boundary (pure insertion or deletion) still needs a visible target. */
export const HUNK_RAIL_MIN_SPAN = MERGE_BOUNDARY_HEIGHT;

export interface HunkRailRange {
  top: number;
  bottom: number;
}

/** One contiguous block of lines that actually changed on a document side. */
export interface ChangedLineRange {
  /** 1-based first line for a non-empty range, or the number of lines before a boundary. */
  startLine: number;
  /** Zero represents an insertion/deletion boundary between two lines. */
  lineCount: number;
}

export interface HunkChangedRanges {
  old: ChangedLineRange[];
  new: ChangedLineRange[];
}

export interface ProjectedHunkRailRange {
  /** Top of the hunk's visible range, clipped to the viewport. */
  rangeTop: number;
  /** Bottom of that visible range, clipped to the viewport. */
  rangeBottom: number;
  /** Viewport position of the action buttons for this hunk. */
  controlTop: number;
}

/** One side's document-coordinate range plus its current viewport offset. */
export interface HunkRailSide {
  range: HunkRailRange | null;
  documentOffset: number;
}

function projectSide(
  range: HunkRailRange,
  documentOffset: number,
  viewportHeight: number,
): MergeScreenRange | null {
  if (!Number.isFinite(range.top) || !Number.isFinite(range.bottom) || !Number.isFinite(documentOffset)) return null;
  const empty = range.bottom <= range.top;
  const start = Math.min(range.top, range.bottom);
  const end = Math.max(range.top, range.bottom);
  const geometry: MergeGeometry = {
    id: 0,
    start: { documentY: start, visibility: "visible" },
    end: empty ? { documentY: start, visibility: "visible" } : { documentY: end, visibility: "visible" },
    empty,
  };
  // Reuse the connector projection: clipping to [0, viewportHeight] and the
  // minimal visible height for an empty boundary come from mergeGeometry.
  return projectMergeRange(geometry, documentOffset, viewportHeight);
}

function placeControl(
  rangeTop: number,
  rangeBottom: number,
  viewportHeight: number,
  controlHeight: number,
): number {
  // Always center on the visible part of the change. A short change and a
  // tall hunk scrolled partly out of view follow the same rule, and clamping
  // keeps the button row reachable when a sliver touches the viewport edge.
  const top = (rangeTop + rangeBottom - controlHeight) / 2;
  return Math.max(0, Math.min(top, viewportHeight - controlHeight));
}

function contiguousRanges(lineNumbers: readonly number[]): ChangedLineRange[] {
  const sorted = [...new Set(lineNumbers)].sort((a, b) => a - b);
  const ranges: ChangedLineRange[] = [];
  for (const line of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && line === last.startLine + last.lineCount) last.lineCount += 1;
    else ranges.push({ startLine: line, lineCount: 1 });
  }
  return ranges;
}

/**
 * Git hunk line counts include surrounding context. The action rail instead
 * follows only the lines that actually changed, so its controls land in the
 * middle of the edit rather than at the beginning of the hunk header.
 */
export function hunkChangedRanges(hunk: Hunk): HunkChangedRanges {
  if (!hunk.lines.some(line => line.kind === "addition" || line.kind === "deletion")) {
    // Older snapshots and fixtures can carry only the hunk header. Without
    // per-line data there is no context to exclude, so the whole hunk is the
    // closest available change extent.
    return {
      old: hunk.old_lines > 0
        ? [{ startLine: hunk.old_start, lineCount: hunk.old_lines }]
        : [{ startLine: hunk.old_start, lineCount: 0 }],
      new: hunk.new_lines > 0
        ? [{ startLine: hunk.new_start, lineCount: hunk.new_lines }]
        : [{ startLine: hunk.new_start, lineCount: 0 }],
    };
  }
  const oldLines: number[] = [];
  const newLines: number[] = [];
  let oldBeforeBoundary = 0;
  let newBeforeBoundary = 0;
  let oldBoundaryFromContext = false;
  let newBoundaryFromContext = false;
  let sawAddition = false;
  let sawDeletion = false;
  for (const line of hunk.lines) {
    if (line.kind === "deletion") {
      sawDeletion = true;
      if (line.old_lineno !== null) oldLines.push(line.old_lineno);
      if (line.new_lineno !== null) newBeforeBoundary = Math.max(newBeforeBoundary, line.new_lineno);
    } else if (line.kind === "addition") {
      sawAddition = true;
      if (line.new_lineno !== null) newLines.push(line.new_lineno);
      if (line.old_lineno !== null) oldBeforeBoundary = Math.max(oldBeforeBoundary, line.old_lineno);
    } else {
      if (!sawAddition && line.old_lineno !== null) {
        oldBeforeBoundary = Math.max(oldBeforeBoundary, line.old_lineno);
        oldBoundaryFromContext = true;
      }
      if (!sawDeletion && line.new_lineno !== null) {
        newBeforeBoundary = Math.max(newBeforeBoundary, line.new_lineno);
        newBoundaryFromContext = true;
      }
    }
  }
  const old = contiguousRanges(oldLines);
  const next = contiguousRanges(newLines);
  return {
    old: old.length ? old : [{ startLine: oldBoundaryFromContext ? oldBeforeBoundary : hunk.old_start, lineCount: 0 }],
    new: next.length ? next : [{ startLine: newBoundaryFromContext ? newBeforeBoundary : hunk.new_start, lineCount: 0 }],
  };
}

/**
 * Project a hunk's left and right document-coordinate ranges into the action
 * rail. The visible union is clipped to the viewport; a hunk that is entirely
 * outside the viewport renders no controls.
 */
export function projectHunkRailSides(
  sides: readonly HunkRailSide[],
  viewportHeight: number,
  controlHeight = HUNK_RAIL_CONTROL_HEIGHT,
): ProjectedHunkRailRange | null {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0 || controlHeight <= 0) return null;
  const projected: MergeScreenRange[] = [];
  for (const side of sides) {
    if (!side.range) continue;
    const screen = projectSide(side.range, side.documentOffset, viewportHeight);
    if (!screen || screen.visibility === "unmeasured") continue;
    projected.push(screen);
  }
  if (!projected.length) return null;
  const visible = projected.length > 1
    ? projected.some((item, index) =>
      projected.slice(index + 1).some(other => shouldConnectMergeRanges(item, other)))
    : projected[0].visibility === "visible";
  if (!visible) return null;
  const rangeTop = Math.min(...projected.map(item => item.top));
  const rangeBottom = Math.max(...projected.map(item => item.bottom));
  if (rangeBottom <= rangeTop) return null;
  return {
    rangeTop,
    rangeBottom,
    controlTop: placeControl(rangeTop, rangeBottom, viewportHeight, controlHeight),
  };
}

export function projectHunkRailRange(
  range: HunkRailRange,
  viewportHeight: number,
  controlHeight = HUNK_RAIL_CONTROL_HEIGHT,
): ProjectedHunkRailRange | null {
  return projectHunkRailSides([{ range, documentOffset: 0 }], viewportHeight, controlHeight);
}

export type HunkRailTone = "added" | "deleted" | "modified";

export function hunkRailTone(hunk: Pick<Hunk, "additions" | "deletions">): HunkRailTone {
  if (hunk.additions > 0 && hunk.deletions === 0) return "added";
  if (hunk.deletions > 0 && hunk.additions === 0) return "deleted";
  return "modified";
}
