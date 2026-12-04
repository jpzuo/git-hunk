import { describe, expect, it, vi } from "vitest";
const confirm = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm }));
vi.mock("../../api", () => ({
  createApi: () => ({
    stashes: async () => [{ name: "stash@{0}", message: "saved changes" }],
    status: async () => ({
      branch: "main",
      upstream: "origin/main",
      staged: [],
      unstaged: [{ path: "tracked.ts" }],
      untracked: [{ path: "new.ts" }],
    }),
  }),
}));
import { CommandRegistry, type CommandContext } from "../registry";

describe("destructive command confirmation", () => {
  for (const id of [
    "git.cleanAll",
    "git.cleanUntracked",
    "git.pushForce",
    "git.stashDropAll",
  ]) {
    it(`does not execute ${id} when confirmation is declined`, async () => {
      confirm.mockResolvedValueOnce(false);
      const run = vi.fn();
      const registry = new CommandRegistry();
      registry.register({ id, title: id, category: "Git", run });
      await registry.execute(id, { repoPath: "/repo" } as CommandContext);
      expect(run).not.toHaveBeenCalled();
      expect(confirm.mock.lastCall?.[0]).toContain("/repo");
    });
  }
  it("executes a confirmed command once and previews the affected files", async () => {
    confirm.mockResolvedValueOnce(true);
    const run = vi.fn();
    const registry = new CommandRegistry();
    registry.register({
      id: "git.cleanAll",
      title: "丢弃所有",
      category: "Git",
      run,
    });
    await registry.execute("git.cleanAll", {
      repoPath: "/repo",
    } as CommandContext);
    expect(run).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain("tracked.ts");
    expect(confirm.mock.lastCall?.[0]).toContain("new.ts");
  });

  it("requires confirmation for an alias of a destructive command", async () => {
    confirm.mockResolvedValueOnce(false);
    const run = vi.fn();
    const registry = new CommandRegistry();
    registry.register({
      id: "git.commitAmend",
      aliases: ["legacy.amend"],
      title: "Amend",
      category: "Git",
      run,
    });
    await registry.execute("legacy.amend", { repoPath: "/repo" } as CommandContext);
    expect(confirm).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});
