import { describe, expect, it } from "vitest";
import {
  mergeBothText, parseConflictDocument, resolveConflictBlock, summarizeConflictDocument,
  type ConflictBlockAction, type ConflictDocumentBlock, type ConflictOffsetRange,
} from "../conflictDocument";

const range = (text: string, needle: string, from = 0): ConflictOffsetRange => {
  const start = text.indexOf(needle, from);
  expect(start).toBeGreaterThanOrEqual(0);
  return { from: start, to: start + needle.length };
};

describe("parseConflictDocument", () => {
  it("parses a simple block with exact offsets, line ranges, and marker spans", () => {
    const text = "before\n<<<<<<< HEAD\nours 1\nours 2\n=======\ntheirs 1\n>>>>>>> topic\nafter\n";
    const doc = parseConflictDocument(text);
    expect(doc.hasMarkers).toBe(true);
    expect(doc.incomplete).toBe(false);
    expect(doc.blocks).toHaveLength(1);
    const block = doc.blocks[0];
    expect(block).toEqual({
      index: 0,
      from: range(text, "<<<<<<< HEAD\n").from,
      to: range(text, "after\n").from,
      openLine: 2, baseLine: null, separatorLine: 5, closeLine: 7,
      oursStartLine: 3, oursEndLine: 4, theirsStartLine: 6, theirsEndLine: 6,
      baseStartLine: null, baseEndLine: null,
      ours: "ours 1\nours 2\n", theirs: "theirs 1\n", base: null,
      oursLines: 2, theirsLines: 1,
      changed: { ours: [3, 4], theirs: [6] },
      markerSpans: {
        open: range(text, "<<<<<<< HEAD\n"),
        base: null,
        separator: range(text, "=======\n"),
        close: range(text, ">>>>>>> topic\n"),
      },
    } satisfies ConflictDocumentBlock);
    expect(block.markerSpans.open.from).toBe(block.from);
    expect(block.markerSpans.close.to).toBe(block.to);
  });

  it("parses diff3 blocks including the base content, range, and marker span", () => {
    const text = "top\n<<<<<<< ours\nlocal\n||||||| base\nancestor\n=======\nremote\n>>>>>>> theirs\nbottom";
    const doc = parseConflictDocument(text);
    expect(doc.hasMarkers).toBe(true);
    expect(doc.incomplete).toBe(false);
    expect(doc.blocks).toHaveLength(1);
    const block = doc.blocks[0];
    expect(block).toMatchObject({
      index: 0,
      openLine: 2, baseLine: 4, separatorLine: 6, closeLine: 8,
      oursStartLine: 3, oursEndLine: 3,
      baseStartLine: 5, baseEndLine: 5,
      theirsStartLine: 7, theirsEndLine: 7,
      ours: "local\n", base: "ancestor\n", theirs: "remote\n",
      oursLines: 1, theirsLines: 1,
      changed: { ours: [3], theirs: [7] },
    });
    expect(block.from).toBe(range(text, "<<<<<<< ours\n").from);
    expect(block.to).toBe(range(text, ">>>>>>> theirs\n").to);
    expect(range(text, ">>>>>>> theirs\n").to).toBe(range(text, "bottom").from);
    expect(block.markerSpans).toEqual({
      open: range(text, "<<<<<<< ours\n"),
      base: range(text, "||||||| base\n"),
      separator: range(text, "=======\n"),
      close: range(text, ">>>>>>> theirs\n"),
    });
  });

  it("handles empty sides and empty diff3 bases with start - 1 inclusive ranges", () => {
    const text = "A\n<<<<<<<\n=======\n>>>>>>>\nB\n";
    const [empty] = parseConflictDocument(text).blocks;
    expect(empty).toMatchObject({
      index: 0,
      openLine: 2, baseLine: null, separatorLine: 3, closeLine: 4,
      oursStartLine: 3, oursEndLine: 2, theirsStartLine: 4, theirsEndLine: 3,
      baseStartLine: null, baseEndLine: null,
      ours: "", theirs: "", base: null,
      oursLines: 0, theirsLines: 0,
      changed: { ours: [], theirs: [] },
    });
    expect(empty.to).toBe(range(text, "B\n").from);
    expect(empty.markerSpans).toEqual({
      open: range(text, "<<<<<<<\n"), base: null, separator: range(text, "=======\n"), close: range(text, ">>>>>>>\n"),
    });

    const diff3 = "<<<<<<< a\nours\n||||||| b\n=======\ntheirs\n>>>>>>> c\n";
    const [withBase] = parseConflictDocument(diff3).blocks;
    expect(withBase).toMatchObject({
      openLine: 1, baseLine: 3, separatorLine: 4, closeLine: 6,
      oursStartLine: 2, oursEndLine: 2, baseStartLine: 4, baseEndLine: 3,
      theirsStartLine: 5, theirsEndLine: 5,
      ours: "ours\n", base: "", theirs: "theirs\n",
      oursLines: 1, theirsLines: 1,
      changed: { ours: [2], theirs: [5] },
    });

    const allEmpty = "<<<<<<< a\n||||||| b\n=======\n>>>>>>> c";
    const [triple] = parseConflictDocument(allEmpty).blocks;
    expect(triple).toMatchObject({
      openLine: 1, baseLine: 2, separatorLine: 3, closeLine: 4,
      oursStartLine: 2, oursEndLine: 1, baseStartLine: 3, baseEndLine: 2,
      theirsStartLine: 4, theirsEndLine: 3,
      ours: "", base: "", theirs: "", oursLines: 0, theirsLines: 0,
      changed: { ours: [], theirs: [] },
    });
    expect(triple.from).toBe(0);
    expect(triple.to).toBe(allEmpty.length);
    expect(triple.markerSpans.close).toEqual({ from: range(allEmpty, ">>>>>>> c").from, to: allEmpty.length });
  });

  it("counts content lines without adding a blank line for a trailing newline", () => {
    const multiline = "<<<<<<< a\nfirst\n\nlast\n=======\nremote\n>>>>>>> b\n";
    const [block] = parseConflictDocument(multiline).blocks;
    expect(block).toMatchObject({
      oursStartLine: 2, oursEndLine: 4, ours: "first\n\nlast\n", oursLines: 3,
      theirsStartLine: 6, theirsEndLine: 6, theirs: "remote\n", theirsLines: 1,
      changed: { ours: [2, 3, 4], theirs: [6] },
    });

    const blank = "<<<<<<< a\n\n=======\n>>>>>>> b\n";
    const [emptyLine] = parseConflictDocument(blank).blocks;
    expect(emptyLine).toMatchObject({
      oursStartLine: 2, oursEndLine: 2, ours: "\n", oursLines: 1,
      theirsStartLine: 4, theirsEndLine: 3, theirs: "", theirsLines: 0,
    });
    expect(emptyLine.changed).toEqual({ ours: [2], theirs: [] });
  });

  it("marks only lines unmatched by compareLines as changed and keeps shared lines neutral", () => {
    const text = [
      "<<<<<<< a",
      "common",
      "aaa",
      "shared",
      "bbb",
      "tail",
      "=======",
      "common",
      "xxx",
      "shared",
      "yyy",
      "tail",
      ">>>>>>> b",
      "",
    ].join("\n");
    const [block] = parseConflictDocument(text).blocks;
    expect(block.ours).toBe("common\naaa\nshared\nbbb\ntail\n");
    expect(block.theirs).toBe("common\nxxx\nshared\nyyy\ntail\n");
    expect(block.oursLines).toBe(5);
    expect(block.theirsLines).toBe(5);
    expect(block.changed).toEqual({ ours: [3, 5], theirs: [9, 11] });
  });

  it("parses CRLF documents with offsets in the original text and LF-normalized content", () => {
    const text = "before\r\n<<<<<<< HEAD\r\nlocal\r\n=======\r\nremote\r\n>>>>>>> topic\r\nafter\r\n";
    const doc = parseConflictDocument(text);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.incomplete).toBe(false);
    const [block] = doc.blocks;
    expect(block).toMatchObject({
      openLine: 2, baseLine: null, separatorLine: 4, closeLine: 6,
      oursStartLine: 3, oursEndLine: 3, theirsStartLine: 5, theirsEndLine: 5,
      ours: "local\n", theirs: "remote\n", base: null,
      oursLines: 1, theirsLines: 1,
      changed: { ours: [3], theirs: [5] },
    });
    expect(block.from).toBe(range(text, "<<<<<<< HEAD\r\n").from);
    expect(block.to).toBe(range(text, "after\r\n").from);
    expect(block.markerSpans).toEqual({
      open: range(text, "<<<<<<< HEAD\r\n"),
      base: null,
      separator: range(text, "=======\r\n"),
      close: range(text, ">>>>>>> topic\r\n"),
    });
    expect(resolveConflictBlock(text, block, "ours")).toBe("before\r\nlocal\nafter\r\n");
    expect(resolveConflictBlock(text, block, "theirs")).toBe("before\r\nremote\nafter\r\n");
  });

  it("supports wider markers and requires matching widths", () => {
    const width = 12;
    const text = "head\n" +
      "<".repeat(width) + " ours\nleft\n" +
      "|".repeat(width) + " base\nold\n" +
      "=".repeat(width) + "\nright\n" +
      ">".repeat(width) + " theirs\n";
    const doc = parseConflictDocument(text);
    expect(doc.incomplete).toBe(false);
    expect(doc.blocks).toHaveLength(1);
    const [block] = doc.blocks;
    expect(block).toMatchObject({
      openLine: 2, baseLine: 4, separatorLine: 6, closeLine: 8,
      ours: "left\n", base: "old\n", theirs: "right\n",
      oursLines: 1, theirsLines: 1,
      changed: { ours: [3], theirs: [7] },
    });
    expect(block.markerSpans.open).toEqual(range(text, "<".repeat(width) + " ours\n"));
    expect(block.markerSpans.base).toEqual(range(text, "|".repeat(width) + " base\n"));
    expect(block.markerSpans.separator).toEqual(range(text, "=".repeat(width) + "\n"));
    expect(block.markerSpans.close).toEqual(range(text, ">".repeat(width) + " theirs\n"));
    expect(block.markerSpans.close.to).toBe(block.to);

    const mismatched = "<<<<<<<\na\n=======\nb\n>>>>>>>>\n";
    expect(parseConflictDocument(mismatched)).toEqual({ blocks: [], hasMarkers: true, incomplete: true });
  });

  it("does not let nested diff3 ancestry markers close the outer block", () => {
    const inner = "<<<<<<<< inner\ninner ours\n========\ninner theirs\n>>>>>>>> inner\n";
    const text = "<<<<<<< outer\nouter ours\n||||||| outer base\n" + inner +
      "=======\nouter theirs\n>>>>>>> outer\n";
    const doc = parseConflictDocument(text);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.hasMarkers).toBe(true);
    expect(doc.incomplete).toBe(false);
    const [block] = doc.blocks;
    expect(block).toMatchObject({
      openLine: 1, baseLine: 3, separatorLine: 9, closeLine: 11,
      oursStartLine: 2, oursEndLine: 2, baseStartLine: 4, baseEndLine: 8,
      theirsStartLine: 10, theirsEndLine: 10,
      ours: "outer ours\n", theirs: "outer theirs\n", base: inner,
      oursLines: 1, theirsLines: 1,
      changed: { ours: [2], theirs: [10] },
    });
    expect(block.markerSpans.base).toEqual(range(text, "||||||| outer base\n"));
  });

  it("keeps same-width nested blocks in current and base content inside the outer block", () => {
    const inner = "<<<<<<<\ninner left\n=======\ninner right\n>>>>>>>\n";
    const currentText = "<<<<<<< outer\nstart\n" + inner + "end\n=======\nouter right\n>>>>>>> outer\n";
    const currentDoc = parseConflictDocument(currentText);
    expect(currentDoc.blocks).toHaveLength(1);
    expect(currentDoc.incomplete).toBe(false);
    const [current] = currentDoc.blocks;
    expect(current).toMatchObject({
      openLine: 1, baseLine: null, separatorLine: 9, closeLine: 11,
      ours: "start\n" + inner + "end\n", theirs: "outer right\n",
      oursLines: 7, theirsLines: 1,
      changed: { ours: [2, 3, 4, 5, 6, 7, 8], theirs: [10] },
    });

    const baseText = "<<<<<<< outer\nlocal\n||||||| outer base\nstart\n" + inner +
      "end\n=======\nremote\n>>>>>>> outer\n";
    const baseDoc = parseConflictDocument(baseText);
    expect(baseDoc.blocks).toHaveLength(1);
    expect(baseDoc.incomplete).toBe(false);
    const [withBase] = baseDoc.blocks;
    expect(withBase).toMatchObject({
      openLine: 1, baseLine: 3, separatorLine: 11, closeLine: 13,
      oursStartLine: 2, oursEndLine: 2, baseStartLine: 4, baseEndLine: 10,
      theirsStartLine: 12, theirsEndLine: 12,
      ours: "local\n", theirs: "remote\n", base: "start\n" + inner + "end\n",
    });
  });

  it("parses sibling blocks in order, including a block at EOF without a trailing newline", () => {
    const first = "<<<<<<< a\none\n=======\ntwo\n>>>>>>> b\n";
    const second = "<<<<<<< c\nthree\nfour\n=======\nfive\n>>>>>>> d";
    const text = "header\n" + first + "middle\n" + second;
    const doc = parseConflictDocument(text);
    expect(doc.hasMarkers).toBe(true);
    expect(doc.incomplete).toBe(false);
    expect(doc.blocks).toHaveLength(2);
    const [block, last] = doc.blocks;
    expect(block).toMatchObject({
      index: 0,
      openLine: 2, separatorLine: 4, closeLine: 6,
      oursStartLine: 3, oursEndLine: 3, theirsStartLine: 5, theirsEndLine: 5,
      ours: "one\n", theirs: "two\n",
      changed: { ours: [3], theirs: [5] },
    });
    expect(block.from).toBe(range(text, "<<<<<<< a\n").from);
    expect(block.to).toBe(range(text, "middle\n").from);
    expect(last).toMatchObject({
      index: 1,
      openLine: 8, separatorLine: 11, closeLine: 13,
      oursStartLine: 9, oursEndLine: 10, theirsStartLine: 12, theirsEndLine: 12,
      ours: "three\nfour\n", theirs: "five\n",
      oursLines: 2, theirsLines: 1,
      changed: { ours: [9, 10], theirs: [12] },
    });
    expect(last.from).toBe(range(text, "<<<<<<< c\n").from);
    expect(last.to).toBe(text.length);
    expect(last.markerSpans.close.to).toBe(text.length);
  });

  it("reports stray or unclosed markers as incomplete without hiding valid blocks", () => {
    const valid = "<<<<<<< a\nours\n=======\ntheirs\n>>>>>>> b\n";
    const unclosed = "<<<<<<< a\nours\n=======\ntheirs\n";
    const missingOpen = "ours\n=======\ntheirs\n>>>>>>> b\n";
    const straySeparator = "text\n=======\nmore\n";
    const strayClose = valid + ">>>>>>> stray\n";
    for (const text of [unclosed, missingOpen, straySeparator, strayClose]) {
      const doc = parseConflictDocument(text);
      expect(doc.hasMarkers).toBe(true);
      expect(doc.incomplete).toBe(true);
    }
    expect(parseConflictDocument(unclosed).blocks).toEqual([]);
    expect(parseConflictDocument(missingOpen).blocks).toEqual([]);
    expect(parseConflictDocument(straySeparator).blocks).toEqual([]);
    const withValid = parseConflictDocument(strayClose);
    expect(withValid.blocks).toHaveLength(1);
    expect(withValid.blocks[0]).toMatchObject({ openLine: 1, closeLine: 5, ours: "ours\n", theirs: "theirs\n" });
  });

  it("recovers complete blocks around a stray or unclosed opening marker", () => {
    const valid = "<<<<<<< a\nours\n=======\ntheirs\n>>>>>>> b\n";
    const withStrayOpen = "<<<<<<< stray\n" + valid;
    const strayDoc = parseConflictDocument(withStrayOpen);
    expect(strayDoc.blocks).toHaveLength(1);
    expect(strayDoc.blocks[0]).toMatchObject({
      index: 0, openLine: 2, closeLine: 6,
      ours: "ours\n", theirs: "theirs\n",
      from: range(withStrayOpen, "<<<<<<< a\n").from,
      to: withStrayOpen.length,
    });
    expect(strayDoc.incomplete).toBe(true);

    const withUnclosed = "<<<<<<< broken\nours\n=======\n" + valid;
    const unclosedDoc = parseConflictDocument(withUnclosed);
    expect(unclosedDoc.blocks).toHaveLength(1);
    expect(unclosedDoc.blocks[0]).toMatchObject({
      index: 0, openLine: 4, closeLine: 8,
      ours: "ours\n", theirs: "theirs\n",
      from: range(withUnclosed, "<<<<<<< a\n").from,
      to: withUnclosed.length,
    });
    expect(unclosedDoc.incomplete).toBe(true);
    expect(unclosedDoc.blocks.some(block => block.openLine === 1)).toBe(false);
  });

  it("treats marker-like strings and indented text as harmless content", () => {
    const text = [
      'const a = "<<<<<<< HEAD";',
      '  const b = "||||||| base";',
      'const c = "=======";',
      'const d = ">>>>>>> topic";',
      "// <<<<<<< HEAD",
      'const indented = "  =======";',
      'const noSpace = "=======not-a-marker";',
      "=======not-a-marker",
      " <<<<<<< indented",
      "  ||||||| indented",
      "  >>>>>>> indented",
      "",
    ].join("\n");
    expect(parseConflictDocument(text)).toEqual({ blocks: [], hasMarkers: false, incomplete: false });
    expect(parseConflictDocument("")).toEqual({ blocks: [], hasMarkers: false, incomplete: false });
  });
});

describe("resolveConflictBlock", () => {
  const diff3Text = "before\n<<<<<<< ours\nours line\n||||||| base\nbase line\n=======\ntheirs line\n>>>>>>> theirs\nafter\n";

  it("replaces the exact block range for ours, theirs, and both while preserving surrounding text", () => {
    const [block] = parseConflictDocument(diff3Text).blocks;
    expect(resolveConflictBlock(diff3Text, block, "ours")).toBe("before\nours line\nafter\n");
    expect(resolveConflictBlock(diff3Text, block, "theirs")).toBe("before\ntheirs line\nafter\n");
    expect(resolveConflictBlock(diff3Text, block, "both")).toBe("before\nours line\ntheirs line\nafter\n");
  });

  it("deduplicates shared lines for both and handles empty sides as deletion or insertion", () => {
    const shared = "<<<<<<< a\nsame\nleft\n=======\nsame\nright\n>>>>>>> b\n";
    const [sharedBlock] = parseConflictDocument(shared).blocks;
    expect(resolveConflictBlock(shared, sharedBlock, "both")).toBe("same\nleft\nright\n");

    const deletion = "before\n<<<<<<< a\n=======\ntheirs\n>>>>>>> b\nafter\n";
    const [deletionBlock] = parseConflictDocument(deletion).blocks;
    expect(deletionBlock).toMatchObject({ ours: "", theirs: "theirs\n", oursLines: 0, oursStartLine: 3, oursEndLine: 2 });
    expect(resolveConflictBlock(deletion, deletionBlock, "ours")).toBe("before\nafter\n");
    expect(resolveConflictBlock(deletion, deletionBlock, "theirs")).toBe("before\ntheirs\nafter\n");
    expect(resolveConflictBlock(deletion, deletionBlock, "both")).toBe("before\ntheirs\nafter\n");

    const insertion = "before\n<<<<<<< a\nours\n=======\n>>>>>>> b\nafter\n";
    const [insertionBlock] = parseConflictDocument(insertion).blocks;
    expect(insertionBlock).toMatchObject({ ours: "ours\n", theirs: "", theirsLines: 0, theirsStartLine: 5, theirsEndLine: 4 });
    expect(resolveConflictBlock(insertion, insertionBlock, "ours")).toBe("before\nours\nafter\n");
    expect(resolveConflictBlock(insertion, insertionBlock, "theirs")).toBe("before\nafter\n");
    expect(resolveConflictBlock(insertion, insertionBlock, "both")).toBe("before\nours\nafter\n");
  });

  it("returns the input unchanged for invalid ranges or unknown actions", () => {
    const [block] = parseConflictDocument(diff3Text).blocks;
    const invalid: ConflictDocumentBlock[] = [
      { ...block, from: -1 },
      { ...block, to: diff3Text.length + 1 },
      { ...block, from: block.to + 1, to: block.from },
      { ...block, from: 1.5 },
      { ...block, to: Number.NaN },
      { ...block, from: Number.POSITIVE_INFINITY },
    ];
    for (const bad of invalid) {
      expect(resolveConflictBlock(diff3Text, bad, "ours")).toBe(diff3Text);
    }
    expect(resolveConflictBlock(diff3Text, block, "unknown" as ConflictBlockAction)).toBe(diff3Text);
  });

  it("supports sequential resolution after reparsing and right-to-left replacement with original offsets", () => {
    const text = "intro\n<<<<<<< a\none\n=======\ntwo\n>>>>>>> b\nmiddle\n<<<<<<< c\nthree\n=======\nfour\n>>>>>>> d\noutro\n";
    const doc = parseConflictDocument(text);
    expect(doc.blocks).toHaveLength(2);

    const afterFirst = resolveConflictBlock(text, doc.blocks[0], "both");
    expect(afterFirst).toBe("intro\none\ntwo\nmiddle\n<<<<<<< c\nthree\n=======\nfour\n>>>>>>> d\noutro\n");
    const reparsed = parseConflictDocument(afterFirst);
    expect(reparsed.blocks).toHaveLength(1);
    expect(reparsed.incomplete).toBe(false);
    expect(reparsed.blocks[0]).toMatchObject({ index: 0, ours: "three\n", theirs: "four\n" });
    const final = resolveConflictBlock(afterFirst, reparsed.blocks[0], "ours");
    expect(final).toBe("intro\none\ntwo\nmiddle\nthree\noutro\n");
    expect(parseConflictDocument(final)).toEqual({ blocks: [], hasMarkers: false, incomplete: false });

    const rightToLeft = resolveConflictBlock(resolveConflictBlock(text, doc.blocks[1], "theirs"), doc.blocks[0], "ours");
    expect(rightToLeft).toBe("intro\none\nmiddle\nfour\noutro\n");
  });
});

describe("mergeBothText", () => {
  it("deduplicates shared leading and trailing lines", () => {
    expect(mergeBothText("head\nleft\nshared\ntail\n", "head\nright\nshared\ntail\n")).toBe("head\nleft\nright\nshared\ntail\n");
    expect(mergeBothText("same\nlines\n", "same\nlines\n")).toBe("same\nlines\n");
    expect(mergeBothText("same", "same")).toBe("same");
    expect(mergeBothText("head\n", "head\ntail\n")).toBe("head\ntail\n");
    expect(mergeBothText("left\ntail\n", "tail\n")).toBe("left\ntail\n");
    expect(mergeBothText("x\nx\n", "x\n")).toBe("x\nx\n");
    expect(mergeBothText("a\n\nb\n", "a\n\nc\n")).toBe("a\n\nb\nc\n");
  });

  it("adds a separator newline only when both non-empty sides need one", () => {
    expect(mergeBothText("a", "b")).toBe("a\nb");
    expect(mergeBothText("a\n", "b")).toBe("a\nb");
    expect(mergeBothText("a", "b\n")).toBe("a\nb\n");
    expect(mergeBothText("a\n", "b\n")).toBe("a\nb\n");
    expect(mergeBothText("a\nb", "c\nd")).toBe("a\nb\nc\nd");
    expect(mergeBothText("a\nb\n", "c\nd\n")).toBe("a\nb\nc\nd\n");
  });

  it("handles empty sides on either or both ends", () => {
    expect(mergeBothText("", "")).toBe("");
    expect(mergeBothText("", "theirs\n")).toBe("theirs\n");
    expect(mergeBothText("", "theirs")).toBe("theirs");
    expect(mergeBothText("ours\n", "")).toBe("ours\n");
    expect(mergeBothText("ours", "")).toBe("ours");
  });
});

describe("summarizeConflictDocument", () => {
  it("maps block summaries and document flags with the requested active index", () => {
    const first = "<<<<<<< a\none\n=======\ntwo\n>>>>>>> b\n";
    const second = "<<<<<<< c\nthree\nfour\n=======\nfive\n>>>>>>> d";
    const text = "header\n" + first + "middle\n" + second;
    const summary = summarizeConflictDocument(parseConflictDocument(text), 1);
    expect(summary).toEqual({
      blocks: [
        { index: 0, openLine: 2, oursLines: 1, theirsLines: 1 },
        { index: 1, openLine: 8, oursLines: 2, theirsLines: 1 },
      ],
      count: 2,
      incomplete: false,
      hasMarkers: true,
      activeIndex: 1,
    });
  });

  it("reports empty blocks and incomplete marker state", () => {
    const summary = summarizeConflictDocument(parseConflictDocument("text\n=======\n"), 0);
    expect(summary).toEqual({ blocks: [], count: 0, incomplete: true, hasMarkers: true, activeIndex: 0 });
    expect(summarizeConflictDocument(parseConflictDocument("plain text\n"), 4)).toEqual({
      blocks: [], count: 0, incomplete: false, hasMarkers: false, activeIndex: 4,
    });
  });
});
