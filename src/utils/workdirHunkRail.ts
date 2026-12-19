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
/** Height of one hunk's pair of icon buttons, matching MergeConnector. */
export const HUNK_RAIL_CONTROL_HEIGHT = 22;
/** A boundary (pure insertion or deletion) still needs a visible target. */
export const HUNK_RAIL_MIN_SPAN = MERGE_BOUNDARY_HEIGHT;

export interface HunkRailRange {
  top: number;
  bottom: number;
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
  rawTop: number,
  viewportHeight: number,
  controlHeight: number,
): number {
  let top: number;
  if (rangeBottom - rangeTop >= controlHeight) {
    // Once the start of a long hunk scrolls above the viewport, its controls
    // stay at the top only while some of that same hunk remains visible.
    top = Math.max(rangeTop, Math.min(rawTop, rangeBottom - controlHeight));
  } else {
    // A sliver shorter than the button row: center the row on the visible
    // sliver, but never let it leave the viewport.
    top = (rangeTop + rangeBottom - controlHeight) / 2;
  }
  return Math.max(0, Math.min(top, viewportHeight - controlHeight));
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
  const projected: { screen: MergeScreenRange; rawTop: number }[] = [];
  for (const side of sides) {
    if (!side.range) continue;
    const screen = projectSide(side.range, side.documentOffset, viewportHeight);
    if (!screen || screen.visibility === "unmeasured") continue;
    projected.push({
      screen,
      rawTop: Math.min(side.range.top, side.range.bottom) + side.documentOffset,
    });
  }
  if (!projected.length) return null;
  const visible = projected.length > 1
    ? projected.some((item, index) =>
      projected.slice(index + 1).some(other => shouldConnectMergeRanges(item.screen, other.screen)))
    : projected[0].screen.visibility === "visible";
  if (!visible) return null;
  const rangeTop = Math.min(...projected.map(item => item.screen.top));
  const rangeBottom = Math.max(...projected.map(item => item.screen.bottom));
  if (rangeBottom <= rangeTop) return null;
  const rawTop = Math.min(...projected.map(item => item.rawTop));
  return {
    rangeTop,
    rangeBottom,
    controlTop: placeControl(rangeTop, rangeBottom, rawTop, viewportHeight, controlHeight),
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
