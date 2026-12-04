import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
import { api, createApi } from "../api";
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
});
