import { describe, expect, it } from "vitest";
import { compareLines, compareText, correspondingLine } from "../mergeDiff";

describe("merge line correspondence", () => {
  it("keeps unchanged anchors across insertions and deletions", () => {
    expect(compareLines(["a", "removed", "b", "c"], ["a", "b", "added", "c"])).toEqual([0, -1, 1, 3]);
  });
  it("matches repeated lines in order", () => {
    const mapping = compareLines(["{", "x", "}", "{", "y", "}"], ["{", "y", "}"]);
    const matched = mapping.filter(line => line >= 0);
    expect(matched).toEqual([0, 1, 2]);
  });
  it("handles empty files and complete replacements", () => {
    expect(compareLines([], ["a"])).toEqual([]);
    expect(compareLines(["a"], [])).toEqual([-1]);
    expect(compareLines(["a", "b"], ["c", "d"])).toEqual([-1, -1]);
    expect(correspondingLine([-1, -1], 1)).toBe(1);
  });
  it("uses nearby anchors for changed lines", () => {
    expect(correspondingLine([0, -1, 3], 1)).toBe(1);
    expect(correspondingLine([-1, 0], 0)).toBe(0);
  });
  it("bounds work for large documents while retaining prefix and suffix", () => {
    const source = ["start", ...Array(1500).fill("old"), "end"];
    const target = ["start", ...Array(1500).fill("new"), "end"];
    const mapping = compareLines(source, target);
    expect(mapping[0]).toBe(0);
    expect(mapping[1]).toBe(-1);
    expect(mapping[mapping.length - 1]).toBe(target.length - 1);
  });
  it("preserves interior anchors in large files with distant changes", () => {
    const source = Array.from({ length: 2500 }, (_, index) => `line ${index}`);
    const target = [...source];
    target[10] = "first change"; target[2400] = "second change";
    const mapping = compareLines(source, target);
    expect(mapping[10]).toBe(-1);
    expect(mapping[1500]).toBe(1500);
    expect(mapping[2400]).toBe(-1);
    expect(mapping[2499]).toBe(2499);
  });
  it("does not reuse cached correspondence after an equal-length edit", () => {
    expect(compareText("a\nx\nz", "a\nx\nz")).toEqual([0, 1, 2]);
    expect(compareText("a\ny\nz", "a\nx\nz")).toEqual([0, -1, 2]);
  });
});
