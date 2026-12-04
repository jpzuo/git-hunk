import { beforeEach, describe, expect, it, vi } from "vitest";

const { api, confirmGitCommand } = vi.hoisted(() => ({
  api: {
    fetch: vi.fn(),
    stashSave: vi.fn(),
    stashPop: vi.fn(),
    commit: vi.fn(),
    amend: vi.fn(),
    stagePaths: vi.fn(),
    status: vi.fn(),
  },
  confirmGitCommand: vi.fn(),
}));
vi.mock("../../api", () => ({ createApi: () => api }));
vi.mock("../confirmation", () => ({ confirmGitCommand }));

import { buildCommands } from "../builtin";
import { CommandRegistry, matchCommands, type CommandContext } from "../registry";

function setup() {
  const registry = new CommandRegistry();
  registry.register(...buildCommands());
  const ctx: CommandContext = {
    repoPath: "/repo",
    hasChanges: true,
    refresh: vi.fn(async () => {}),
    reloadHistory: vi.fn(async () => {}),
    openDiff: vi.fn(),
    getCommitMessage: () => "message",
    setCommitMessage: vi.fn(),
    showView: vi.fn(),
    openBranchQuickPick: vi.fn(),
    openTagManager: vi.fn(),
    openUpdaterDialog: vi.fn(),
  };
  return { registry, ctx };
}

beforeEach(() => {
  vi.resetAllMocks();
  confirmGitCommand.mockResolvedValue(true);
  api.status.mockResolvedValue({
    staged: [{ path: "staged.ts" }],
    unstaged: [{ path: "tracked.ts" }],
    untracked: [{ path: "new.ts" }],
  });
});

describe("command identity and compatibility", () => {
  it("registers unique primary IDs, aliases and display titles", () => {
    const { registry } = setup();
    const commands = registry.all();
    const ids = commands.flatMap((cmd) => [cmd.id, ...(cmd.aliases ?? [])]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(commands.map((cmd) => cmd.title)).size).toBe(commands.length);
  });

  it.each([
    ["git.commitStaged", "git.commit", "commit staged", "commit"],
    ["git.commitStagedAmend", "git.commitAmend", "修改已暂存提交", "amend"],
    ["git.stashPopLatest", "git.stashPop", "stash pop latest", "stashPop"],
  ] as const)("resolves, searches and executes old ID %s", async (alias, id, query, action) => {
    const { registry, ctx } = setup();
    const primary = registry.get(id);
    expect(registry.get(alias)).toBe(primary);
    expect(registry.all().some((cmd) => cmd.id === alias)).toBe(false);
    for (const search of [alias, query]) {
      const matches = matchCommands(registry.all(), search, ctx);
      expect(matches.some((match) => match.command === primary)).toBe(true);
      expect(matches.filter((match) => match.command.id === id)).toHaveLength(1);
    }
    await registry.execute(alias, ctx);
    expect(api[action]).toHaveBeenCalledOnce();
    expect(confirmGitCommand).toHaveBeenCalledWith(id, primary?.title, "/repo");
    registry.unregister(id);
    expect(registry.get(alias)).toBeUndefined();
    await expect(registry.execute(alias, ctx)).rejects.toThrow("unknown command");
  });

  it("keeps primary availability and confirmation checks when executing an alias", async () => {
    const { registry, ctx } = setup();
    await expect(registry.execute("git.commitStaged", { ...ctx, repoPath: null }))
      .rejects.toThrow("not available");
    expect(api.commit).not.toHaveBeenCalled();
    confirmGitCommand.mockResolvedValue(false);
    await registry.execute("git.commitStagedAmend", ctx);
    expect(api.amend).not.toHaveBeenCalled();
  });

  it.each([
    ["git.checkout", "git.viewBranches", "检出到", "openBranchQuickPick"],
    ["git.branch", "git.viewBranches", "创建分支", "openBranchQuickPick"],
    ["git.deleteBranch", "git.viewBranches", "删除分支", "openBranchQuickPick"],
    ["git.renameBranch", "git.viewBranches", "重命名分支", "openBranchQuickPick"],
    ["git.deleteTag", "git.viewTags", "删除标签", "openTagManager"],
    ["app.checkUpdates", "app.showAbout", "检查更新", "openUpdaterDialog"],
  ] as const)("maps shared manager entry %s to one command", async (alias, id, query, callback) => {
    const { registry, ctx } = setup();
    expect(registry.get(alias)).toBe(registry.get(id));
    const matches = matchCommands(registry.all(), query, ctx);
    expect(matches.filter((match) => match.command.id === id)).toHaveLength(1);
    expect(matches.some((match) => match.command.id === alias)).toBe(false);
    await registry.execute(alias, ctx);
    expect(ctx[callback]).toHaveBeenCalledOnce();
  });
});

describe("fetch scope and pruning", () => {
  it.each([
    ["git.fetch", false, false],
    ["git.fetchPrune", false, true],
    ["git.fetchAll", true, false],
  ] as const)("%s uses its stated options", async (id, all, prune) => {
    const { registry, ctx } = setup();
    await registry.execute(id, ctx);
    expect(api.fetch).toHaveBeenCalledExactlyOnceWith(undefined, { all, prune });
    expect(ctx.refresh).toHaveBeenCalledOnce();
    expect(ctx.reloadHistory).toHaveBeenCalledOnce();
  });
});

describe("stash scope", () => {
  it.each([
    ["git.stash", false, false],
    ["git.stashIncludeUntracked", true, false],
    ["git.stashKeepIndex", false, true],
  ] as const)("%s uses its stated options", async (id, includeUntracked, keepIndex) => {
    const { registry, ctx } = setup();
    await registry.execute(id, ctx);
    expect(api.stashSave).toHaveBeenCalledExactlyOnceWith(
      "stashed from command palette", includeUntracked, keepIndex,
    );
  });
});

describe("commit scope", () => {
  it.each([
    ["git.commit", "commit", false],
    ["git.commitAmend", "amend", false],
    ["git.commitAll", "commit", true],
    ["git.commitAllAmend", "amend", true],
  ] as const)("%s commits only its stated scope", async (id, action, stageAll) => {
    const { registry, ctx } = setup();
    await registry.execute(id, ctx);
    expect(api[action]).toHaveBeenCalledExactlyOnceWith("message");
    if (stageAll) {
      expect(api.stagePaths).toHaveBeenCalledExactlyOnceWith(["tracked.ts", "new.ts"]);
      expect(api.stagePaths.mock.invocationCallOrder[0]).toBeLessThan(
        api[action].mock.invocationCallOrder[0],
      );
    } else {
      expect(api.stagePaths).not.toHaveBeenCalled();
    }
    expect(ctx.setCommitMessage).toHaveBeenCalledExactlyOnceWith("");
  });
});
