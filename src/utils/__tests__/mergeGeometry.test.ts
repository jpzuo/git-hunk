import { describe, expect, it } from "vitest";
import { MERGE_BOUNDARY_HEIGHT, projectMergeRange, shouldConnectMergeRanges, type MergeBoundary, type MergeGeometry, type MergeScreenRange } from "../mergeGeometry";
const point = (documentY: number): MergeBoundary => ({ documentY, visibility: "visible" });
const unknown = (visibility: "above" | "below" | "unmeasured"): MergeBoundary => ({ documentY: null, visibility });
const range = (start: MergeBoundary, end = start, empty = false): MergeGeometry => ({ id: 0, start, end, empty });
const screen = (visibility: MergeScreenRange["visibility"]): MergeScreenRange => ({ top: 0, bottom: 0, empty: false, visibility });

describe("merge connector viewport geometry", () => {
  it("keeps a visible side connected when the other is above or below the screen", () => {
    const visible = projectMergeRange(range(point(100), point(150)), -80, 300);
    expect(visible).toMatchObject({ top: 20, bottom: 70, visibility: "visible" });
    for (const direction of ["above", "below"] as const) {
      const offscreen = projectMergeRange(range(unknown(direction), unknown(direction)), -80, 300);
      expect(offscreen.visibility).toBe(direction);
      expect(shouldConnectMergeRanges(visible, offscreen)).toBe(true);
      expect(shouldConnectMergeRanges(offscreen, visible)).toBe(true);
      expect(offscreen.top).toBe(direction === "above" ? 0 : 300);
      expect(offscreen.bottom).toBe(offscreen.top);
    }
  });
  it("does not drop a block spanning the rendered viewport", () => {
    expect(projectMergeRange(range(unknown("above"), unknown("below")), -2000, 400))
      .toEqual({ top: 0, bottom: 400, empty: false, visibility: "visible" });
  });
  it("clips at the true viewport edges, never at an invented line-height offset", () => {
    expect(projectMergeRange(range(point(100), point(700)), -200, 400))
      .toEqual({ top: 0, bottom: 400, empty: false, visibility: "visible" });
    expect(projectMergeRange(range(point(100), point(250)), -200, 400).bottom).toBe(50);
  });
  it("reprojects cached document coordinates immediately when scroll changes", () => {
    const geometry = range(point(500), point(570));
    expect(projectMergeRange(geometry, -450, 300)).toMatchObject({ top: 50, bottom: 120 });
    expect(projectMergeRange(geometry, -480, 300)).toMatchObject({ top: 20, bottom: 90 });
  });
  it("retains the two-pixel empty boundary, including a partially clipped one", () => {
    expect(projectMergeRange(range(point(100), point(100), true), -50, 300)).toMatchObject({ top: 50, bottom: 50 + MERGE_BOUNDARY_HEIGHT, empty: true });
    expect(projectMergeRange(range(point(100), point(100), true), -101, 300)).toMatchObject({ top: 0, bottom: 1, visibility: "visible" });
  });
  it("discards only two ends outside the same edge or genuinely unmeasured coordinates", () => {
    expect(shouldConnectMergeRanges(screen("above"), screen("above"))).toBe(false);
    expect(shouldConnectMergeRanges(screen("below"), screen("below"))).toBe(false);
    expect(shouldConnectMergeRanges(screen("above"), screen("below"))).toBe(true);
    expect(shouldConnectMergeRanges(screen("visible"), screen("unmeasured"))).toBe(false);
    expect(projectMergeRange(range(unknown("unmeasured")), 0, 300).visibility).toBe("unmeasured");
    expect(projectMergeRange(range(point(10)), 0, 0).visibility).toBe("unmeasured");
  });
  it("does not reappear when both endpoints have passed above the screen", () => {
    const geometry = range(point(100), point(130));
    const previous = projectMergeRange(geometry, -120, 300), after = projectMergeRange(geometry, -200, 300);
    expect(previous.visibility).toBe("visible");
    expect(after.visibility).toBe("above");
    expect(shouldConnectMergeRanges(after, after)).toBe(false);
  });
});
