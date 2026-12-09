import { describe, expect, it } from "vitest";
import {
  allConflictsResolved,
  containsConflictMarker,
  resolveBlockInText,
  resolveWholeFile,
} from "../conflictResolution";
import type { ConflictBlock } from "../../historyTypes";

const base = {
  base_content: "base\n" as string | null,
  ours_content: "ours\n" as string | null,
  theirs_content: "theirs\n" as string | null,
  ours_exists: true,
  theirs_exists: true,
};

describe("resolveWholeFile", () => {
  it("accepts either side verbatim", () => {
    expect(resolveWholeFile(base, "ours")).toEqual({ content: "ours\n", available: true });
    expect(resolveWholeFile(base, "theirs")).toEqual({ content: "theirs\n", available: true });
  });

  it("concatenates ours then theirs for both", () => {
    expect(resolveWholeFile(base, "both")).toEqual({
      content: "ours\ntheirs\n",
      available: true,
    });
  });

  it("deletes the file when accepting a side that no longer exists", () => {
    // 对方删除：接受「当前」但当前侧不存在 → 文件应被删除。
    const deletedByUs = { ...base, ours_exists: false, ours_content: null };
    expect(resolveWholeFile(deletedByUs, "ours")).toEqual({ content: null, available: true });
  });

  it("degrades both to the surviving side when one side was deleted", () => {
    const deletedByThem = { ...base, theirs_exists: false, theirs_content: null };
    expect(resolveWholeFile(deletedByThem, "both")).toEqual({
      content: "ours\n",
      available: true,
    });
  });

  it("refuses the base version when there is no common ancestor", () => {
    const noBase = { ...base, base_content: null };
    const resolved = resolveWholeFile(noBase, "base");
    expect(resolved.available).toBe(false);
    expect(resolved.reason).toContain("共同祖先");
  });
});

describe("containsConflictMarker", () => {
  it("detects each marker kind and ignores harmless text", () => {
    expect(containsConflictMarker("<<<<<<< HEAD\n")).toBe(true);
    expect(containsConflictMarker("=======\n")).toBe(true);
    expect(containsConflictMarker(">>>>>>> topic\n")).toBe(true);
    expect(containsConflictMarker("||||||| base\n")).toBe(true);
    expect(containsConflictMarker("const a = '<<<<<<<';\n")).toBe(false);
    expect(containsConflictMarker("resolved\n")).toBe(false);
  });
});

describe("resolveBlockInText", () => {
  const block: ConflictBlock = {
    index: 0,
    start_line: 2,
    end_line: 6,
    current_content: "current\n",
    incoming_content: "incoming\n",
    base_content: null,
  };
  const text = ["head\n", "<<<<<<< HEAD\n", "current\n", "=======\n", "incoming\n", ">>>>>>> x\n", "tail\n"].join("");

  it("replaces the whole block with the chosen side", () => {
    expect(resolveBlockInText(text, block, "current")).toBe("head\ncurrent\ntail\n");
    expect(resolveBlockInText(text, block, "incoming")).toBe("head\nincoming\ntail\n");
  });

  it("keeps both sides in order for both", () => {
    expect(resolveBlockInText(text, block, "both")).toBe("head\ncurrent\nincoming\ntail\n");
  });

  it("leaves the text untouched for an out-of-range block", () => {
    expect(resolveBlockInText(text, { ...block, start_line: 99, end_line: 100 }, "current")).toBe(text);
  });
});

describe("allConflictsResolved", () => {
  it("requires every file to be resolved", () => {
    const files = [{ path: "a" }, { path: "b" }];
    expect(allConflictsResolved(files, new Set(["a"]))).toBe(false);
    expect(allConflictsResolved(files, new Set(["a", "b"]))).toBe(true);
  });
});
