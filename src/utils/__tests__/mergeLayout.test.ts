import { describe, expect, it } from "vitest";
import { buildMergeLayout, type MergeSide } from "../mergeLayout";
const sides: MergeSide[] = ["ours", "result", "theirs"];
function verify(texts: [string, string, string]) {
  const layout = buildMergeLayout(...texts);
  sides.forEach((side, index) => {
    const length = texts[index].replace(/\r\n/g, "\n").split("\n").length;
    expect(length + layout.spacers[side].reduce((sum, spacer) => sum + spacer.rows, 0)).toBe(layout.rows);
    let previous = 0;
    for (const block of layout.blocks) {
      const range = block[side];
      expect(range.from).toBeGreaterThanOrEqual(previous);
      expect(range.to).toBeGreaterThanOrEqual(range.from);
      expect(range.to).toBeLessThanOrEqual(length);
      const paddingBefore = layout.spacers[side].filter(spacer => spacer.before <= range.from).reduce((sum, spacer) => sum + spacer.rows, 0);
      // Zero-length changes put their own padding at the beginning of the block.
      const ownPadding = range.from === range.to ? block.height : 0;
      expect(range.from + paddingBefore - ownPadding).toBe(block.row);
      previous = range.to;
    }
  });
  return layout;
}
describe("three-way merge layout", () => {
  it("aligns unchanged content without padding", () => {
    expect(verify(["a\nb", "a\nb", "a\nb"]).blocks).toEqual([]);
  });
  it("pads unequal replacements and preserves following anchors", () => {
    const layout = verify(["a\nx\ny\nz", "a\nb\nz", "a\nu\nv\nw\nz"]);
    expect(layout.blocks[0].height).toBe(3);
    expect(layout.spacers.result).toEqual([{ before: 2, rows: 2 }]);
  });
  it("handles insertions, deletions, EOF, blank files and CRLF", () => {
    for (const texts of [
      ["a\nb", "a", "a\nb\nc"],
      ["x\na", "a", "a"],
      ["", "x\ny", ""],
      ["a\r\nx\r\nz", "a\r\nz", "a\r\ny\r\nz"],
      ["a\nx\nb\ny\nc", "a\nb\nc", "a\nz\nb\nc"],
    ] as [string, string, string][]) verify(texts);
  });
  it("connects only changed sides, including inserted blank lines", () => {
    const layout = verify(["a\nb", "a\nb", "a\n\nb"]);
    expect(layout.blocks[0].changed).toEqual({ ours: false, theirs: true });
  });
  it("keeps all panes at identical block boundaries across varied edits", () => {
    let seed = 17;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
    for (let trial = 0; trial < 200; trial++) {
      const texts = Array.from({ length: 3 }, () => Array.from({ length: random() % 15 + 1 }, () => String(random() % 5)).join("\n")) as [string, string, string];
      verify(texts);
    }
  });
});
