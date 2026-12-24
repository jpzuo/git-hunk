// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConflictMergeData } from "../../historyTypes";
import {
  legacyMergeDraftExists,
  mergeDraftKey,
  previousMergeDraft,
  readMergeDraft,
  removeLegacyMergeDraft,
  removeMergeDraft,
  saveMergeDraft,
  type MergeDraft,
} from "../mergeDrafts";

type DraftInput = Omit<MergeDraft, "schema">;

const file: ConflictMergeData = {
  path: "file.ts",
  conflict_kind: "both_modified",
  base_content: "",
  ours_content: "",
  theirs_content: "",
  ours_exists: true,
  theirs_exists: true,
  ours_bytes_base64: null,
  theirs_bytes_base64: null,
  initial_result: "",
  conflict_blocks: [],
  worktree_exists: true,
  version_token: "index",
  worktree_token: "disk1",
  binary: false,
};

const PREFIX = "git-hunk.merge-draft.v3:";
const LEGACY_PREFIX = "git-hunk.merge-draft.v1:";

function draft(overrides: Partial<DraftInput> = {}): DraftInput {
  return {
    content: "draft",
    exists: true,
    version: "index",
    worktree: "disk1",
    updated: 1,
    ...overrides,
  };
}

function persist(key: string, overrides: Partial<DraftInput> = {}): void {
  localStorage.setItem(
    key,
    JSON.stringify({ schema: 3, ...draft(overrides) }),
  );
}

function legacyKey(
  workspace: string,
  target: Pick<
    ConflictMergeData,
    "path" | "version_token" | "worktree_token"
  > = file,
): string {
  return (
    LEGACY_PREFIX +
    JSON.stringify([
      workspace,
      target.path,
      target.version_token,
      target.worktree_token,
    ])
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("merge drafts", () => {
  it("uses the v3 prefix and keeps the workspace/file token array key", () => {
    const key = mergeDraftKey("/tokens", file);
    expect(key.startsWith(PREFIX)).toBe(true);
    expect(JSON.parse(key.slice(PREFIX.length))).toEqual([
      "/tokens",
      "file.ts",
      "index",
      "disk1",
    ]);
  });

  it("stores schema 3 and distinguishes an empty result from deletion", () => {
    const key = mergeDraftKey("/empty", file);
    expect(saveMergeDraft(key, draft({ content: "", exists: false }))).toBe(
      true,
    );
    expect(readMergeDraft(key)).toMatchObject({
      schema: 3,
      content: "",
      exists: false,
      updated: 1,
    });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      schema: 3,
      content: "",
      exists: false,
    });

    saveMergeDraft(key, draft({ content: "", exists: true, updated: 2 }));
    expect(readMergeDraft(key)?.exists).toBe(true);

    removeMergeDraft(key);
    expect(readMergeDraft(key)).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("does not silently reuse a draft after the worktree changed", () => {
    const workspace = "/changed";
    persist(mergeDraftKey(workspace, file), {
      content: "old draft",
      worktree: "disk1",
      updated: 1,
    });
    persist(
      mergeDraftKey(workspace, { ...file, worktree_token: "disk3" }),
      { content: "newer other worktree", worktree: "disk3", updated: 5 },
    );
    persist(
      mergeDraftKey(workspace, { ...file, version_token: "other" }),
      { content: "other version", updated: 99 },
    );
    // A schema-3-looking value under the legacy prefix must not be consulted.
    persist(legacyKey(workspace, { ...file, worktree_token: "disk4" }), {
      content: "legacy prefix",
      updated: 100,
    });

    const changed = { ...file, worktree_token: "disk2" };
    expect(readMergeDraft(mergeDraftKey(workspace, changed))).toBeNull();
    expect(previousMergeDraft(workspace, changed)?.content).toBe(
      "newer other worktree",
    );
    expect(previousMergeDraft(workspace, changed)?.worktree).toBe("disk3");
    expect(previousMergeDraft("/other", changed)).toBeNull();
  });

  it("retains an in-memory draft when persistent storage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const workspace = "/quota";
    const key = mergeDraftKey(workspace, file);
    expect(saveMergeDraft(key, draft({ content: "unsaved", updated: 1 }))).toBe(
      false,
    );
    expect(localStorage.getItem(key)).toBeNull();
    expect(readMergeDraft(key)).toMatchObject({
      schema: 3,
      content: "unsaved",
    });
    expect(
      previousMergeDraft(workspace, { ...file, worktree_token: "disk2" })
        ?.content,
    ).toBe("unsaved");
  });

  it("detects and removes only an exact legacy v1 draft", () => {
    const workspace = "/legacy";
    const exact = legacyKey(workspace);
    const otherWorktree = legacyKey(workspace, {
      ...file,
      worktree_token: "disk2",
    });
    const oldDraft = JSON.stringify({
      content: "old draft",
      exists: true,
      version: "index",
      worktree: "disk1",
      updated: 1,
      mergeSession: { blocks: [], choices: {} },
    });
    localStorage.setItem(exact, oldDraft);
    localStorage.setItem(otherWorktree, oldDraft);

    expect(legacyMergeDraftExists(workspace, file)).toBe(true);
    expect(
      legacyMergeDraftExists(workspace, { ...file, worktree_token: "disk2" }),
    ).toBe(true);
    expect(
      legacyMergeDraftExists(workspace, { ...file, worktree_token: "disk9" }),
    ).toBe(false);
    expect(
      legacyMergeDraftExists(workspace, { ...file, path: "other.ts" }),
    ).toBe(false);
    expect(
      legacyMergeDraftExists(workspace, { ...file, version_token: "other" }),
    ).toBe(false);
    expect(legacyMergeDraftExists("/other", file)).toBe(false);

    // Old payloads have no schema 3 and are ignored by the new reader.
    expect(readMergeDraft(exact)).toBeNull();

    removeLegacyMergeDraft(workspace, file);
    expect(localStorage.getItem(exact)).toBeNull();
    expect(legacyMergeDraftExists(workspace, file)).toBe(false);
    expect(localStorage.getItem(otherWorktree)).toBe(oldDraft);
    expect(
      legacyMergeDraftExists(workspace, { ...file, worktree_token: "disk2" }),
    ).toBe(true);
    expect(readMergeDraft(exact)).toBeNull();
  });

  it("does not treat new v3 drafts as legacy drafts", () => {
    const workspace = "/new-only";
    const key = mergeDraftKey(workspace, file);
    expect(saveMergeDraft(key, draft({ content: "new" }))).toBe(true);
    expect(legacyMergeDraftExists(workspace, file)).toBe(false);
    expect(localStorage.getItem(legacyKey(workspace))).toBeNull();
    expect(readMergeDraft(key)?.content).toBe("new");
  });

  it("ignores legacy detection and removal storage failures", () => {
    const workspace = "/legacy-failure";
    localStorage.setItem(legacyKey(workspace), "old");

    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(() => removeLegacyMergeDraft(workspace, file)).not.toThrow();
    vi.restoreAllMocks();
    expect(legacyMergeDraftExists(workspace, file)).toBe(true);

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(legacyMergeDraftExists(workspace, file)).toBe(false);
    expect(legacyMergeDraftExists(workspace, file)).toBe(false);
  });

  const malformed: Array<[string, string]> = [
    ["invalid JSON", "{"],
    ["null JSON", "null"],
    ["array JSON", "[]"],
    [
      "old schema without version marker",
      JSON.stringify({
        content: "old",
        exists: true,
        version: "index",
        worktree: "disk1",
        updated: 1,
        mergeSession: {},
      }),
    ],
    [
      "unsupported schema 2",
      JSON.stringify({ schema: 2, ...draft() }),
    ],
    [
      "non-numeric schema",
      JSON.stringify({ schema: "3", ...draft() }),
    ],
    [
      "non-string content",
      JSON.stringify({ schema: 3, ...draft(), content: 1 }),
    ],
    [
      "non-boolean exists",
      JSON.stringify({ schema: 3, ...draft(), exists: "true" }),
    ],
    [
      "non-string version",
      JSON.stringify({ schema: 3, ...draft(), version: null }),
    ],
    [
      "non-string worktree",
      JSON.stringify({ schema: 3, ...draft(), worktree: 1 }),
    ],
    [
      "non-number updated",
      JSON.stringify({ schema: 3, ...draft(), updated: "1" }),
    ],
    [
      "non-finite updated",
      '{"schema":3,"content":"x","exists":true,"version":"index","worktree":"disk1","updated":1e999}',
    ],
  ];

  it.each(malformed)("ignores malformed draft: %s", (label, raw) => {
    const key = mergeDraftKey(`/malformed/${label}`, file);
    localStorage.setItem(key, raw);
    expect(readMergeDraft(key)).toBeNull();
  });

  it("does not cache a malformed entry and reads it once repaired", () => {
    const workspace = "/repair";
    const key = mergeDraftKey(workspace, file);
    localStorage.setItem(
      key,
      JSON.stringify({ schema: 3, ...draft(), exists: "yes" }),
    );
    expect(readMergeDraft(key)).toBeNull();

    persist(key, { content: "repaired", updated: 7 });
    expect(readMergeDraft(key)).toMatchObject({
      schema: 3,
      content: "repaired",
      updated: 7,
    });
  });

  it("caches valid localStorage drafts in memory", () => {
    const workspace = "/memory-cache";
    const key = mergeDraftKey(workspace, file);
    persist(key, { content: "cached" });
    expect(readMergeDraft(key)?.content).toBe("cached");

    localStorage.clear();
    expect(readMergeDraft(key)?.content).toBe("cached");
    removeMergeDraft(key);
    expect(readMergeDraft(key)).toBeNull();
  });
});
