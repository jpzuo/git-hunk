import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
import { api, createApi } from "../api";
import { isGitOperationRunning } from "../utils/gitOperationState";
import { StaleWorkspaceError } from "../utils/actionErrors";

const status = (workdir: string) => ({
  workdir,
  branch: "feature",
  staged: [],
  unstaged: [],
  untracked: [],
});
beforeEach(async () => {
  invoke.mockReset();
  invoke.mockResolvedValue(status("/repo/A"));
  await api.openWorkspace("/repo/A");
  invoke.mockClear();
});

describe("workspace-bound IPC", () => {
  it("binds snapshot directory and preview reads to the workspace and commit", async () => {
    const client = createApi("/repo/A");
    await client.commitTree("a".repeat(40), "src");
    await client.commitFilePreview("b".repeat(40), "src/unchanged.ts");
    expect(invoke.mock.calls).toEqual([
      ["repo_commit_tree", { workspace: "/repo/A", oid: "a".repeat(40), path: "src" }],
      ["repo_commit_file_preview", { workspace: "/repo/A", oid: "b".repeat(40), path: "src/unchanged.ts" }],
    ]);
    expect(isGitOperationRunning("/repo/A")).toBe(false);
  });

  it("retains a dispatched worktree result after switching while sharing repository busy state", async () => {
    const repoId = "/worktree-test/.git";
    invoke.mockResolvedValueOnce({ ...status("/worktree-test/main"), repository_id: repoId });
    await api.openWorkspace("/worktree-test/main");
    const client = createApi("/worktree-test/main");
    const plan = {
      input: { mode: "new_branch" as const, branch: "feature/login", start_ref: "HEAD", path: "/worktree-test/feature" },
      repository_id: repoId, reference: "refs/heads/feature/login", oid: "abc123",
    };
    let finish!: (result: unknown) => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = client.createWorktree(plan, "project");
    invoke.mockResolvedValueOnce({ ...status("/worktree-test/linked"), repository_id: repoId });
    await api.switchWorkspace("/worktree-test/linked");
    expect(isGitOperationRunning("/worktree-test/linked")).toBe(true);
    const result = { state: "created", path: plan.input.path, branch: plan.input.branch, error: null, catalog_error: null };
    finish(result);
    await expect(pending).resolves.toEqual(result);
    expect(isGitOperationRunning("/worktree-test/linked")).toBe(false);
    expect(invoke).toHaveBeenCalledWith("repo_worktree_create", { workspace: "/worktree-test/main", plan, group: "project" });
    await expect(client.createWorktree(plan, "project")).rejects.toBeInstanceOf(StaleWorkspaceError);
  });

  it.each([
    [undefined, undefined, false, false],
    [undefined, { prune: true }, false, true],
    [undefined, { all: true }, true, false],
    [undefined, { all: true, prune: true }, true, true],
    ["upstream", { prune: true }, false, true],
  ] as const)("passes fetch scope and prune options to IPC: %s %o", async (remote, options, all, prune) => {
    await createApi("/repo/A").fetch(remote, options);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("repo_fetch", {
      workspace: "/repo/A", remote: remote ?? null, all, prune,
    });
  });

  it("sends an explicit workspace with a relative file operation", async () => {
    await createApi("/repo/A").stageFile("same-name.ts");
    expect(invoke).toHaveBeenCalledWith("repo_stage_file", {
      workspace: "/repo/A",
      path: "same-name.ts",
    });
  });

  it("rejects a delayed response after switching workspaces", async () => {
    const client = createApi("/repo/A");
    let finish!: (result: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = client.branches();
    const rejected =
      expect(pending).rejects.toBeInstanceOf(StaleWorkspaceError);
    invoke.mockResolvedValueOnce(status("/repo/B"));
    await api.switchWorkspace("/repo/B");
    finish([{ name: "branch-from-A" }]);
    await rejected;
    await expect(client.stageFile("same-name.ts")).rejects.toBeInstanceOf(
      StaleWorkspaceError,
    );
    expect(
      invoke.mock.calls.filter(([name]) => name === "repo_stage_file"),
    ).toHaveLength(0);
  });

  it("does not revive an old workflow when switching A to B to A", async () => {
    const old = createApi("/repo/A");
    invoke.mockResolvedValueOnce(status("/repo/B"));
    await api.switchWorkspace("/repo/B");
    invoke.mockResolvedValueOnce(status("/repo/A"));
    await api.switchWorkspace("/repo/A");
    await expect(old.commit("old draft")).rejects.toBeInstanceOf(
      StaleWorkspaceError,
    );
    invoke.mockResolvedValueOnce({ short_oid: "new" });
    await expect(createApi("/repo/A").commit("current draft")).resolves.toEqual(
      { short_oid: "new" },
    );
  });

  it("includes the displayed version in hunk mutation requests", async () => {
    await createApi("/repo/A").discardHunk("file.ts", 1, "shown-version");
    expect(invoke).toHaveBeenCalledWith("repo_discard_hunk", {
      workspace: "/repo/A",
      path: "file.ts",
      hunkIndex: 1,
      expectedVersion: "shown-version",
    });
  });

  it.each([
    ["src/app.ts", "./target", { status: "resolved", path: "/repo/A/src/target.ts" }],
    ["src/app.ts", "react", { status: "external" }],
    ["src/app.ts", "./missing", { status: "unresolved", reason: "not_found" }],
    ["src/app.ts", "../outside", { status: "unresolved", reason: "outside_workspace" }],
    ["src/app.ts", "/etc/passwd", { status: "unresolved", reason: "blocked" }],
  ] as const)(
    "resolves import %s -> %s with workspace-scoped IPC and passes through the result",
    async (importer, specifier, result) => {
      const client = createApi("/repo/A");
      invoke.mockResolvedValueOnce(result);
      await expect(client.resolveImport(importer, specifier)).resolves.toEqual(result);
      expect(invoke).toHaveBeenCalledExactlyOnceWith("repo_resolve_import", {
        workspace: "/repo/A",
        importer,
        specifier,
      });
      expect(isGitOperationRunning("/repo/A")).toBe(false);
    },
  );
});


describe("Git operation availability state", () => {
  it("tracks overlapping writes per workspace and clears failures", async () => {
    const client = createApi("/repo/A");
    let finish!: (value: unknown) => void;
    let fail!: (error: unknown) => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    invoke.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const first = client.fetch();
    const second = client.push();
    const rejection = expect(second).rejects.toThrow("network failed");
    expect(isGitOperationRunning("/repo/A")).toBe(true);
    expect(isGitOperationRunning("/repo/B")).toBe(false);
    finish({});
    await first;
    expect(isGitOperationRunning("/repo/A")).toBe(true);
    fail("network failed");
    await rejection;
    expect(isGitOperationRunning("/repo/A")).toBe(false);
  });

  it("does not mark status reads or cancellation as a running write", async () => {
    let finish!: (value: unknown) => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = createApi("/repo/A").status();
    expect(isGitOperationRunning("/repo/A")).toBe(false);
    finish(status("/repo/A"));
    await pending;
    await createApi("/repo/A").cancelOperation();
    expect(isGitOperationRunning("/repo/A")).toBe(false);
  });

  it("sends explorer file operations as workspace writes", async () => {
    const client = createApi("/repo/A");
    invoke.mockResolvedValue({ items: [], errors: [] });
    await client.createFile("src/new.ts");
    await client.renameEntry("src/a.ts", "src/b.ts");
    await client.moveEntries(["rel:src/a.ts"], "docs", "overwrite");
    await client.deleteEntries(["docs/a.ts"], true);
    expect(invoke.mock.calls).toEqual([
      ["repo_fs_create_file", { workspace: "/repo/A", path: "src/new.ts" }],
      ["repo_fs_rename", { workspace: "/repo/A", path: "src/a.ts", newName: "src/b.ts" }],
      ["repo_fs_move", { workspace: "/repo/A", sources: ["rel:src/a.ts"], destDir: "docs", onConflict: "overwrite" }],
      ["repo_fs_delete", { workspace: "/repo/A", paths: ["docs/a.ts"], permanent: true }],
    ]);
    expect(isGitOperationRunning("/repo/A")).toBe(false);
  });
});
