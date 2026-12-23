import { describe, expect, it } from "vitest";
import { cleanMergeAncestor, parseMergeMarkers, stripMergeMarkerLines } from "../mergeMarkers";
import { containsConflictMarker } from "../conflictResolution";

const wrap = (current: string, incoming: string, base?: string, width = 7) =>
  "<".repeat(width) + " HEAD\n" + current + (base === undefined ? "" : "|".repeat(width) + " base\n" + base) +
  "=".repeat(width) + "\n" + incoming + ">".repeat(width) + " Temporary merge branch 2\n";

describe("merge marker recovery", () => {
  it("parses whole blocks with diff3 ancestry and custom marker sizes", () => {
    for (const width of [7, 8, 12]) {
      const marker = wrap("local\n", "remote\n", "ancestor\n", width);
      const text = "before\n" + marker + "after\n";
      expect(parseMergeMarkers(text)).toEqual([
        { from: 7, to: 7 + marker.length, current: "local\n", incoming: "remote\n", base: "ancestor\n" },
      ]);
      expect(containsConflictMarker(marker)).toBe(true);
    }
  });

  it("does not let nested end markers close an outer diff3 block", () => {
    const ancestor = "{\n" + wrap("old left\n", "old right\n", undefined, 8) + "}\n";
    const outer = wrap("{\nlocal\n}\n", "{\nremote\n}\n", ancestor);
    const parsed = parseMergeMarkers(outer);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].base).toBe(ancestor);
    expect(cleanMergeAncestor(outer)).toBe("{\n}\n");
  });

  it("cleans same-width nested ancestry and keeps shared context", () => {
    const inner = wrap("left\n", "right\n");
    const outer = wrap("start\n" + inner + "end\n", "start\nother\nend\n");
    expect(parseMergeMarkers(outer)).toHaveLength(1);
    expect(cleanMergeAncestor(outer)).toBe("start\nend\n");
  });

  it("preserves clean drafts and marker-like strings inside code", () => {
    const text = "const a = '<<<<<<< HEAD';\nconst b = '=======';\nconst c = '>>>>>>> topic';\n";
    expect(stripMergeMarkerLines(text)).toBe(text);
    expect(containsConflictMarker(text)).toBe(false);
    expect(cleanMergeAncestor(text)).toBe(text);
  });
});
