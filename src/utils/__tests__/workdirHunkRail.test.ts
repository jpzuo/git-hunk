import { describe, expect, it } from "vitest";
import {
  HUNK_RAIL_CONTROL_HEIGHT,
  HUNK_RAIL_MIN_SPAN,
  hunkChangedRanges,
  hunkRailTone,
  projectHunkRailRange,
  projectHunkRailSides,
} from "../workdirHunkRail";

describe("projectHunkRailRange", () => {
  it("centers a fully visible hunk's controls on its changed lines", () => {
    expect(projectHunkRailRange({ top: 164, bottom: 204 }, 882)).toEqual({
      rangeTop: 164,
      rangeBottom: 204,
      controlTop: 173,
    });
  });

  it("hides hunks that are entirely above or below the viewport", () => {
    expect(projectHunkRailRange({ top: -60, bottom: 0 }, 882)).toBeNull();
    expect(projectHunkRailRange({ top: 882, bottom: 902 }, 882)).toBeNull();
    expect(projectHunkRailRange({ top: 900, bottom: 920 }, 882)).toBeNull();
  });

  it("centers controls in the visible part of a tall hunk", () => {
    expect(projectHunkRailRange({ top: -200, bottom: 300 }, 882)).toMatchObject({
      rangeTop: 0,
      rangeBottom: 300,
      controlTop: 139,
    });
    expect(projectHunkRailRange({ top: 800, bottom: 1200 }, 882)?.controlTop).toBe(830);
    expect(projectHunkRailRange({ top: 870, bottom: 1200 }, 882)).toEqual({
      rangeTop: 870,
      rangeBottom: 882,
      controlTop: 860,
    });
  });

  it("keeps a short or partially visible hunk's controls inside the viewport", () => {
    const visible = projectHunkRailRange({ top: 100, bottom: 110 }, 300)!;
    expect(visible.rangeTop).toBe(100);
    expect(visible.rangeBottom).toBe(110);
    expect(visible.controlTop).toBeGreaterThanOrEqual(0);
    expect(visible.controlTop + HUNK_RAIL_CONTROL_HEIGHT).toBeLessThanOrEqual(300);

    const atBottom = projectHunkRailRange({ top: 290, bottom: 310 }, 300)!;
    expect(atBottom.controlTop + HUNK_RAIL_CONTROL_HEIGHT).toBeLessThanOrEqual(300);
    expect(atBottom.controlTop).toBeGreaterThanOrEqual(0);
  });

  it("gives a zero-height insertion or deletion boundary a visible span", () => {
    expect(projectHunkRailRange({ top: 120, bottom: 120 }, 300)).toEqual({
      rangeTop: 120,
      rangeBottom: 120 + HUNK_RAIL_MIN_SPAN,
      controlTop: 120 - (HUNK_RAIL_CONTROL_HEIGHT - HUNK_RAIL_MIN_SPAN) / 2,
    });
  });

  it("ignores unmeasured geometry", () => {
    expect(projectHunkRailRange({ top: Number.NaN, bottom: 10 }, 300)).toBeNull();
    expect(projectHunkRailRange({ top: 0, bottom: 10 }, 0)).toBeNull();
  });
});

describe("projectHunkRailSides", () => {
  it("unions both versions' visible ranges using document coordinates and viewport offsets", () => {
    expect(projectHunkRailSides([
      { range: { top: 100, bottom: 140 }, documentOffset: -50 },
      { range: { top: 100, bottom: 160 }, documentOffset: -50 },
    ], 800)).toEqual({ rangeTop: 50, rangeBottom: 110, controlTop: 69 });
  });

  it("keeps document ranges stable while scrolling only changes offsets", () => {
    const sides = [
      { range: { top: 500, bottom: 540 }, documentOffset: -400 },
      { range: { top: 500, bottom: 540 }, documentOffset: -400 },
    ];
    const first = projectHunkRailSides(sides, 600)!;
    const scrolled = projectHunkRailSides(sides.map(side => ({ ...side, documentOffset: side.documentOffset - 100 })), 600)!;
    expect(scrolled.rangeTop).toBe(first.rangeTop - 100);
    expect(scrolled.rangeBottom).toBe(first.rangeBottom - 100);
    expect(scrolled.controlTop).toBe(first.controlTop - 100);
  });

  it("shows a hunk when one side is above and the other is below the viewport", () => {
    expect(projectHunkRailSides([
      { range: { top: 0, bottom: 40 }, documentOffset: -100 },
      { range: { top: 0, bottom: 40 }, documentOffset: 850 },
    ], 800)).toEqual({ rangeTop: 0, rangeBottom: 800, controlTop: 389 });
  });

  it("hides a hunk when both sides are outside the same viewport edge", () => {
    expect(projectHunkRailSides([
      { range: { top: 0, bottom: 40 }, documentOffset: -100 },
      { range: { top: 0, bottom: 40 }, documentOffset: -100 },
    ], 800)).toBeNull();
  });

  it("keeps an empty boundary visible with the shared minimal span", () => {
    const projected = projectHunkRailSides([
      { range: { top: 200, bottom: 200 }, documentOffset: -100 },
    ], 800)!;
    expect(projected.rangeBottom - projected.rangeTop).toBe(HUNK_RAIL_MIN_SPAN);
  });
});

describe("hunkRailTone", () => {
  it("distinguishes pure additions and deletions from replacements", () => {
    expect(hunkRailTone({ additions: 2, deletions: 0 })).toBe("added");
    expect(hunkRailTone({ additions: 0, deletions: 2 })).toBe("deleted");
    expect(hunkRailTone({ additions: 2, deletions: 1 })).toBe("modified");
    expect(hunkRailTone({ additions: 0, deletions: 0 })).toBe("modified");
  });
});

describe("hunkChangedRanges", () => {
  const line = (kind: "context" | "addition" | "deletion", content: string, old_lineno: number | null, new_lineno: number | null) =>
    ({ kind, content, old_lineno, new_lineno, no_newline: false });

  it("excludes leading, trailing and internal context from a modified hunk", () => {
    const hunk = {
      index: 0, header: "", old_start: 17, old_lines: 8, new_start: 17, new_lines: 9,
      additions: 2, deletions: 0,
      lines: [
        line("context", "17", 17, 17), line("context", "18", 18, 18),
        line("context", "19", 19, 19), line("context", "20", 20, 20),
        line("addition", "new1", null, 21), line("addition", "new2", null, 22),
        line("context", "23", 21, 23), line("context", "24", 22, 24),
        line("addition", "new3", null, 25),
        line("context", "26", 23, 26),
      ],
    };
    expect(hunkChangedRanges(hunk)).toEqual({
      old: [{ startLine: 20, lineCount: 0 }],
      new: [{ startLine: 21, lineCount: 2 }, { startLine: 25, lineCount: 1 }],
    });
  });

  it("separates old and new replacements and handles a whole-file deletion", () => {
    const replacement = {
      index: 0, header: "", old_start: 4, old_lines: 5, new_start: 4, new_lines: 4,
      additions: 2, deletions: 3,
      lines: [
        line("context", "before", 4, 4),
        line("deletion", "old1", 5, null), line("deletion", "old2", 6, null), line("deletion", "old3", 7, null),
        line("addition", "new1", null, 5), line("addition", "new2", null, 6),
        line("context", "after", 8, 7),
      ],
    };
    expect(hunkChangedRanges(replacement)).toEqual({
      old: [{ startLine: 5, lineCount: 3 }],
      new: [{ startLine: 5, lineCount: 2 }],
    });
    const deletion = {
      ...replacement, old_start: 1, old_lines: 3, new_start: 0, new_lines: 0, additions: 0, deletions: 3,
      lines: [line("deletion", "a", 1, null), line("deletion", "b", 2, null), line("deletion", "c", 3, null)],
    };
    expect(hunkChangedRanges(deletion)).toEqual({
      old: [{ startLine: 1, lineCount: 3 }],
      new: [{ startLine: 0, lineCount: 0 }],
    });
  });

  it("uses the hunk boundary when there is no surrounding context", () => {
    const insertion = {
      index: 0, header: "", old_start: 20, old_lines: 0, new_start: 21, new_lines: 2,
      additions: 2, deletions: 0,
      lines: [
        line("addition", "first", null, 21),
        line("addition", "second", null, 22),
      ],
    };
    expect(hunkChangedRanges(insertion)).toEqual({
      old: [{ startLine: 20, lineCount: 0 }],
      new: [{ startLine: 21, lineCount: 2 }],
    });
  });
});
