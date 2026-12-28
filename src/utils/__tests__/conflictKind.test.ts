import { describe, expect, it } from "vitest";
import type { ConflictKind } from "../../historyTypes";
import { conflictKindLabel } from "../conflictKind";

describe("conflictKindLabel", () => {
  it.each([
    ["both_modified", "双方都修改了此文件"],
    ["both_added", "双方都新增了此文件"],
    ["deleted_by_us", "本地版本删除了此文件（传入版本的修改仍保留）"],
    ["deleted_by_them", "传入版本删除了此文件（本地版本的修改仍保留）"],
    ["added_by_us", "此路径只有本地版本（新增或重命名）"],
    ["added_by_them", "此路径只有传入版本（新增或重命名）"],
    ["both_deleted", "双方都删除了此路径（重命名或删除冲突）"],
  ] as [ConflictKind, string][])("describes %s", (kind, label) => {
    expect(conflictKindLabel(kind)).toBe(label);
  });

  it("falls back when the backend sends an unknown kind", () => {
    expect(conflictKindLabel("future_kind" as ConflictKind)).toBe("合并冲突");
    expect(conflictKindLabel(null)).toBe("合并冲突");
    expect(conflictKindLabel(undefined)).toBe("合并冲突");
  });
});
