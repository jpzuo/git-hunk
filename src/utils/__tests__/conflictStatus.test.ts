import { describe, expect, it } from "vitest";
import type { ChangedFile, RepoStatus } from "../../types";
import { conflictSummaryLabel, isStillConflicted } from "../conflictStatus";

const file = (path: string, status: ChangedFile["status"]): ChangedFile => ({
  path,
  old_path: null,
  status,
  area: status === "conflicted" ? "unstaged" : "staged",
  additions: 0,
  deletions: 0,
  binary: false,
  conflict_count: 0,
});

const status = (staged: ChangedFile[], unstaged: ChangedFile[]): Pick<RepoStatus, "staged" | "unstaged"> => ({
  staged,
  unstaged,
});

describe("isStillConflicted", () => {
  it("detects an unmerged path after applying a result", () => {
    expect(isStillConflicted(status([], [file("a.txt", "conflicted")]), "a.txt")).toBe(true);
    expect(isStillConflicted(status([file("a.txt", "conflicted")], []), "a.txt")).toBe(true);
  });

  it("does not treat a staged or unrelated path as conflicted", () => {
    expect(isStillConflicted(status([file("a.txt", "modified")], []), "a.txt")).toBe(false);
    expect(isStillConflicted(status([], [file("b.txt", "conflicted")]), "a.txt")).toBe(false);
  });
});

describe("conflictSummaryLabel", () => {
  it("reports file count and real text block count when details are loaded", () => {
    expect(conflictSummaryLabel(2, 3, true)).toBe("2 个未解决的冲突文件，3 个文本冲突块");
  });

  it("omits the block suffix for markerless conflicts or basic status", () => {
    expect(conflictSummaryLabel(2, 0, true)).toBe("2 个未解决的冲突文件");
    expect(conflictSummaryLabel(2, 3, false)).toBe("2 个未解决的冲突文件");
    expect(conflictSummaryLabel(0, 0, true)).toBe("");
  });
});
