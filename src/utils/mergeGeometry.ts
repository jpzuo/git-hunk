export type MergeVisibility = "visible" | "above" | "below" | "unmeasured";
export interface MergeBoundary { documentY: number | null; visibility: MergeVisibility }
export interface MergeGeometry { id: number; start: MergeBoundary; end: MergeBoundary; empty: boolean }
export interface MergeScreenRange { top: number; bottom: number; empty: boolean; visibility: MergeVisibility }
export const MERGE_BOUNDARY_HEIGHT = 2;

/** Keep document positions until rendering, so scrolling cannot stale pixel endpoints. */
export function projectMergeRange(range: MergeGeometry, documentOffset: number, height: number): MergeScreenRange {
  const project = (boundary: MergeBoundary) => boundary.documentY !== null ? boundary.documentY + documentOffset
    : boundary.visibility === "above" ? -Infinity : boundary.visibility === "below" ? Infinity : null;
  const start = project(range.start), end = project(range.end);
  if (start === null || end === null || height <= 0) return { top: 0, bottom: 0, empty: range.empty, visibility: "unmeasured" };
  const bottom = range.empty ? start + MERGE_BOUNDARY_HEIGHT : end;
  const visibility = bottom < 0 ? "above" : start > height ? "below" : "visible";
  const clamp = (y: number) => Math.max(0, Math.min(height, y));
  return { top: clamp(start), bottom: clamp(bottom), empty: range.empty, visibility };
}

/** One visible end is sufficient; two opposite offscreen ends still cross the viewport. */
export function shouldConnectMergeRanges(a: MergeScreenRange, b: MergeScreenRange): boolean {
  return a.visibility !== "unmeasured" && b.visibility !== "unmeasured" &&
    !(a.visibility === "above" && b.visibility === "above") && !(a.visibility === "below" && b.visibility === "below");
}
