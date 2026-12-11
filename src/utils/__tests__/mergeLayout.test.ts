import { describe, expect, it } from "vitest";
import { buildMergeLayout, buildMergeScrollRegions, mapMergeLine, mergeScrollTarget, type MergeLayout, type MergeSide } from "../mergeLayout";
const sides: MergeSide[] = ["ours", "result", "theirs"];
function verify(texts: [string, string, string]) {
  const layout = buildMergeLayout(...texts);
  expect(Object.keys(layout)).toEqual(["blocks"]);
  sides.forEach((side, index) => {
    const length = texts[index].replace(/\r\n/g, "\n").split("\n").length;
    let previous = 0;
    for (const block of layout.blocks) {
      const range = block[side];
      expect(range.from).toBeGreaterThanOrEqual(previous);
      expect(range.to).toBeGreaterThanOrEqual(range.from);
      expect(range.to).toBeLessThanOrEqual(length);
      previous = range.to;
    }
  });
  return layout;
}
describe("three-way merge correspondence without padding", () => {
  it("retains fractional progress in a wrapped context line", () => {
    const layout = buildMergeLayout("a\nx\ny\nz", "a\nb\nz", "a\nu\nv\nw\nz");
    expect(mergeScrollTarget(layout, { origin: "theirs", line: 4, fraction: 0.65 }, "ours"))
      .toEqual({ from: 3, to: 4, progress: 0.65 });
  });
  it("maps a change directly from its source side, retaining block progress", () => {
    const layout = buildMergeLayout("a\nx\ny\nz", "a\nb\nz", "a\nu\nv\nw\nz");
    const anchor = { origin: "theirs" as const, line: 2, fraction: 0.4, region: layout.blocks[0], progress: 0.47 };
    expect(mergeScrollTarget(layout, anchor, "ours")).toEqual({ from: 1, to: 3, progress: 0.47 });
    expect(mergeScrollTarget(layout, anchor, "result")).toEqual({ from: 1, to: 2, progress: 0.47 });
  });
  it("maps a deletion to a boundary instead of adding visual rows", () => {
    const layout = buildMergeLayout("a\nx\ny\nz", "a\nz", "a\nu\nz");
    expect(mergeScrollTarget(layout, { origin: "ours", line: 2, fraction: 0.5, region: layout.blocks[0], progress: 0.75 }, "result"))
      .toEqual({ from: 1, to: 1, progress: 0.75 });
  });
  it("crosses an empty result boundary without skipping 39 incoming lines", () => {
    const layout: MergeLayout = { blocks: [{ ours: { from: 56, to: 56 }, result: { from: 56, to: 56 },
      theirs: { from: 56, to: 95 }, changed: { ours: false, theirs: true } }] };
    const [region] = buildMergeScrollRegions(layout, 16);
    expect(region.result).toEqual({ from: 40, to: 72 });
    expect(region.theirs).toEqual({ from: 40, to: 111 });
    const target = (line: number, origin: MergeSide, side: MergeSide) => {
      const source = region[origin];
      const mapped = mergeScrollTarget(layout, { origin, line, fraction: 0, region, progress: (line - source.from) / (source.to - source.from) }, side);
      return mapped.from + (mapped.to - mapped.from) * mapped.progress;
    };
    const before = target(55.99, "result", "theirs"), after = target(56.01, "result", "theirs");
    expect(after - before).toBeGreaterThan(0);
    expect(after - before).toBeLessThan(0.05);
    expect(target(56, "result", "theirs")).toBeGreaterThan(56);
    expect(target(56, "result", "theirs")).toBeLessThan(95);
    for (const line of [40, 55.99, 56, 56.01, 72]) {
      expect(target(target(line, "result", "theirs"), "theirs", "result")).toBeCloseTo(line);
    }
    // Scroll context never changes document correspondence or adds layout rows.
    expect(layout.blocks[0].result).toEqual({ from: 56, to: 56 });
  });
  it("joins overlapping scroll regions consistently across all three panes", () => {
    const layout: MergeLayout = { blocks: [
      { ours: { from: 30, to: 30 }, result: { from: 30, to: 30 }, theirs: { from: 30, to: 69 }, changed: { ours: false, theirs: true } },
      { ours: { from: 34, to: 35 }, result: { from: 34, to: 36 }, theirs: { from: 73, to: 74 }, changed: { ours: true, theirs: true } },
    ] };
    expect(buildMergeScrollRegions(layout, 8)).toEqual([{ ours: { from: 22, to: 43 }, result: { from: 22, to: 44 }, theirs: { from: 22, to: 82 } }]);
  });
  it("keeps unchanged text at its original logical lines", () => {
    const layout = verify(["a\nb", "a\nb", "a\nb"]);
    expect(layout.blocks).toEqual([]);
    expect(mapMergeLine(layout, "ours", "result", 1)).toBe(1);
  });
  it("maps anchors after unequal replacements without inserting visual rows", () => {
    const layout = verify(["a\nx\ny\nz", "a\nb\nz", "a\nu\nv\nw\nz"]);
    expect(layout.blocks[0].ours).toEqual({ from: 1, to: 3 });
    expect(layout.blocks[0].result).toEqual({ from: 1, to: 2 });
    expect(mapMergeLine(layout, "ours", "result", 3)).toBe(2);
    expect(mapMergeLine(layout, "result", "theirs", 2)).toBe(4);
  });
  it("handles insertions, deletions, EOF, blank files and CRLF", () => {
    for (const texts of [
      ["a\nb", "a", "a\nb\nc"], ["x\na", "a", "a"], ["", "x\ny", ""],
      ["a\r\nx\r\nz", "a\r\nz", "a\r\ny\r\nz"],
      ["a\nx\nb\ny\nc", "a\nb\nc", "a\nz\nb\nc"],
    ] as [string, string, string][]) verify(texts);
  });
  it("keeps real inserted blank lines as document changes", () => {
    const layout = verify(["a\nb", "a\nb", "a\n\nb"]);
    expect(layout.blocks[0].changed).toEqual({ ours: false, theirs: true });
    expect(layout.blocks[0].theirs).toEqual({ from: 1, to: 2 });
  });
  it("keeps ranges ordered across varied edits", () => {
    let seed = 17;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
    for (let trial = 0; trial < 200; trial++) {
      const texts = Array.from({ length: 3 }, () => Array.from({ length: random() % 15 + 1 }, () => String(random() % 5)).join("\n")) as [string, string, string];
      verify(texts);
    }
  });
});
