// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  mergeDraftKey,
  readMergeDraft,
  saveMergeDraft,
  removeMergeDraft,
  previousMergeDraft,
} from "../mergeDrafts";
const file = {
  path: "file.ts",
  version_token: "index",
  worktree_token: "disk1",
};
beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});
describe("merge drafts", () => {
  it("distinguishes an empty result from deletion", () => {
    const key = mergeDraftKey("/empty", file);
    saveMergeDraft(key, {
      content: "",
      exists: false,
      version: "index",
      worktree: "disk1",
      updated: 1,
    });
    expect(readMergeDraft(key)?.exists).toBe(false);
    saveMergeDraft(key, {
      content: "",
      exists: true,
      version: "index",
      worktree: "disk1",
      updated: 2,
    });
    expect(readMergeDraft(key)?.exists).toBe(true);
    removeMergeDraft(key);
    expect(readMergeDraft(key)).toBeNull();
  });
  it("does not silently reuse a draft after the worktree changed", () => {
    const key = mergeDraftKey("/changed", file);
    saveMergeDraft(key, {
      content: "old draft",
      exists: true,
      version: "index",
      worktree: "disk1",
      updated: 1,
    });
    const changed = { ...file, worktree_token: "disk2" };
    expect(readMergeDraft(mergeDraftKey("/changed", changed))).toBeNull();
    expect(previousMergeDraft("/changed", changed as never)?.content).toBe(
      "old draft",
    );
    expect(previousMergeDraft("/other", changed as never)).toBeNull();
  });
  it("retains an in-memory draft when persistent storage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const key = mergeDraftKey("/quota", file);
    expect(
      saveMergeDraft(key, {
        content: "unsaved",
        exists: true,
        version: "index",
        worktree: "disk1",
        updated: 1,
      }),
    ).toBe(false);
    expect(readMergeDraft(key)?.content).toBe("unsaved");
  });
});
