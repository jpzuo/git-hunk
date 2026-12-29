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

import type { RepoStatus } from "../../types";
import { buildCommands } from "../builtin";
import { buildKeybindingHints, keybindings } from "../keybindings";
import { buildMenuEntries } from "../menus";
import { paletteGroups } from "../paletteGroups";
import { CommandRegistry, getCommandDisabledReason, matchCommands, type CommandContext } from "../registry";

function setup() {
  const registry = new CommandRegistry();
  registry.register(...buildCommands());
  const ctx: CommandContext = {
    repoPath: "/repo",
    hasChanges: true,
    status: {
      workdir: "/repo", branch: "main", has_head: true, detached: false,
      operation: null, upstream: "origin/main", ahead: 0, behind: 0,
      staged: [{ path: "staged.ts", status: "modified" }],
      unstaged: [{ path: "tracked.ts", status: "modified" }],
      untracked: [{ path: "new.ts", status: "untracked" }],
    } as RepoStatus,
    stashCount: 1,
    operationRunning: false,
    refresh: vi.fn(async () => {}),
    reloadHistory: vi.fn(async () => {}),
    openDiff: vi.fn(),
    getCommitMessage: () => "message",
    setCommitMessage: vi.fn(),
    showView: vi.fn(),
    openBranchQuickPick: vi.fn(),
    openTagManager: vi.fn(),
    openUpdaterDialog: vi.fn(),
    openRemoteWorkflow: vi.fn(),
    publishBranch: vi.fn(async () => {}),
    syncChanges: vi.fn(async () => {}),
    pullChanges: vi.fn(async () => {}),
    pushChanges: vi.fn(async () => {}),
    pushForce: vi.fn(async () => {}),
    fetchChanges: vi.fn(async () => {}),
    explorer: {
      focusSearch: vi.fn(),
      newFile: vi.fn(),
      newFolder: vi.fn(),
      rename: vi.fn(),
      delete: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      refresh: vi.fn(),
      collapseAll: vi.fn(),
    },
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
  it("assigns every builtin to an object category, including cross-object actions", () => {
    const { registry } = setup();
    const groups = new Set<string>(paletteGroups.map(group => group.id));
    for (const command of registry.all()) {
      expect(command.paletteGroup, command.id).toBeDefined();
      expect(groups.has(command.paletteGroup!), command.id).toBe(true);
      expect(command.paletteGroup).not.toBe("other");
    }
    expect(registry.get("git.pushTags")!.paletteGroup).toBe("tags");
    expect(registry.get("git.pushTag")!.paletteGroup).toBe("tags");
    expect(registry.get("git.stashBranch")!.paletteGroup).toBe("stash");
    expect(registry.get("git.viewHistory")!.paletteGroup).toBe("commits");
    expect(registry.get("git.createWorktree")!.paletteGroup).toBe("workspace");
    expect(registry.get("git.stageCurrentHunk")!.paletteGroup).toBe("changes");
  });

  it("registers unique primary IDs, aliases and display titles", () => {
    const { registry } = setup();
    const commands = registry.all();
    const ids = commands.flatMap((cmd) => [cmd.id, ...(cmd.aliases ?? [])]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(commands.map((cmd) => cmd.title)).size).toBe(commands.length);
  });

  it.each([
    ["git.commitStaged", "git.commit", "commit staged", "commit", "git.commit"],
    ["git.commitStagedAmend", "git.commitAmend", "修改已暂存提交", "amend", "git.commit"],
    ["git.stashPopLatest", "git.stashPop", "stash pop latest", "stashPop", "git.stashApply"],
  ] as const)("resolves, searches and executes old ID %s", async (alias, id, query, action, queryTargetId) => {
    const { registry, ctx } = setup();
    const primary = registry.get(id);
    expect(registry.get(alias)).toBe(primary);
    expect(registry.all().some((cmd) => cmd.id === alias)).toBe(false);
    const queryTarget = registry.get(queryTargetId)!;
    for (const [search, target] of [[alias, primary], [query, queryTarget]] as const) {
      const matches = matchCommands(registry.all(), search, ctx);
      expect(matches.some((match) => match.command === target), search).toBe(true);
      expect(matches.some((match) => match.command.id === alias)).toBe(false);
      expect(matches.filter((match) => match.command.id === target!.id)).toHaveLength(1);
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

  it.each(["隙光", "Hunklight", "关于 Hunklight", "关于 git-hunk"])(
    "finds About & Updates with brand keyword %s",
    (query) => {
      const { registry, ctx } = setup();
      const matches = matchCommands(registry.all(), query, ctx);
      expect(matches.filter((match) => match.command.id === "app.showAbout")).toHaveLength(1);
    },
  );
});

describe("file save availability", () => {
  it("keeps file.save available for an already saved editable document", async () => {
    const { registry, ctx } = setup();
    const saveFile = vi.fn(async () => {});
    const cleanEditableContext = { ...ctx, canSaveFile: true, saveFile };

    await registry.execute("file.save", cleanEditableContext);
    await registry.execute("file.save", cleanEditableContext);

    expect(saveFile).toHaveBeenCalledTimes(2);
    expect(getCommandDisabledReason(registry.get("file.save")!, cleanEditableContext)).toBeUndefined();
  });

  it("still disables file.save for read-only or missing file contexts", () => {
    const { registry, ctx } = setup();
    const command = registry.get("file.save")!;

    expect(command.enabled?.({ ...ctx, canSaveFile: false })).toBe(false);
    expect(command.enabled?.({ ...ctx, canSaveFile: undefined })).toBe(false);
  });
});

describe("explorer search command", () => {
  it("registers explorer.search and shows files before focusing the search input", async () => {
    const { registry, ctx } = setup();
    const command = registry.get("explorer.search");
    expect(command).toBeDefined();
    expect(command!.paletteGroup).toBe("files");
    expect(command!.title).toContain("搜索目录或文件名");
    expect(command!.keybindingHint).toBe("Ctrl+Shift+E");

    await registry.execute("explorer.search", ctx);

    expect(ctx.showView).toHaveBeenCalledExactlyOnceWith("files");
    expect(ctx.explorer!.focusSearch).toHaveBeenCalledOnce();
    expect(vi.mocked(ctx.showView).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(ctx.explorer!.focusSearch).mock.invocationCallOrder[0],
    );
  });

  it("enables explorer.search only with an open repository and explorer actions", () => {
    const { registry, ctx } = setup();
    const command = registry.get("explorer.search")!;

    expect(command.enabled?.(ctx)).toBe(true);
    expect(getCommandDisabledReason(command, ctx)).toBeUndefined();
    expect(command.enabled?.({ ...ctx, repoPath: null })).toBe(false);
    expect(command.enabled?.({ ...ctx, explorer: undefined })).toBe(false);

    expect(getCommandDisabledReason(command, { ...ctx, repoPath: null })).toBeDefined();
    expect(getCommandDisabledReason(command, { ...ctx, explorer: undefined })).toBeDefined();
  });

  it("finds explorer.search by ID, title and keywords in the command palette", () => {
    const { registry, ctx } = setup();
    for (const query of ["explorer.search", "搜索目录或文件名", "文件名"]) {
      const matches = matchCommands(registry.all(), query, ctx);
      expect(matches.filter((match) => match.command.id === "explorer.search"), query).toHaveLength(1);
      expect(matches.find((match) => match.command.id === "explorer.search")?.disabledReason, query).toBeUndefined();
    }
  });

  it("rejects explorer.search without a repository or explorer actions", async () => {
    const { registry, ctx } = setup();
    await expect(registry.execute("explorer.search", { ...ctx, repoPath: null })).rejects.toThrow("not available");
    await expect(registry.execute("explorer.search", { ...ctx, explorer: undefined })).rejects.toThrow("not available");
    expect(ctx.explorer!.focusSearch).not.toHaveBeenCalled();
  });
});

describe("fetch scope and pruning", () => {
  it.each([
    ["git.fetch", false, false],
    ["git.fetchPrune", false, true],
    ["git.fetchAll", true, false],
  ] as const)("%s asks the injected action layer for its stated options", async (id, all, prune) => {
    const { registry, ctx } = setup();
    await registry.execute(id, ctx);
    // 范围与修剪由动作层负责落地，命令只声明意图，避免两处各写一份参数。
    expect(ctx.fetchChanges).toHaveBeenCalledExactlyOnceWith({ all, prune });
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("refuses to run when the action layer is unavailable", async () => {
    const { registry, ctx } = setup();
    await expect(registry.execute("git.fetch", { ...ctx, fetchChanges: undefined }))
      .rejects.toThrow("当前无法执行抓取");
  });
});

describe("stash scope", () => {
  it.each([
    ["git.stash", false, false],
    ["git.stashIncludeUntracked", true, true],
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
    expect(api[action]).toHaveBeenCalledExactlyOnceWith("message", undefined);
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

  it.each([
    ["git.commit", "commit"],
    ["git.commitAmend", "amend"],
    ["git.commitAll", "commit"],
    ["git.commitAllAmend", "amend"],
  ] as const)("%s forwards the current commit options", async (id, action) => {
    const { registry, ctx } = setup();
    ctx.getCommitOptions = () => ({ noVerify: true });
    ctx.onCommitSucceeded = vi.fn();
    await registry.execute(id, ctx);
    expect(api[action]).toHaveBeenCalledExactlyOnceWith("message", { noVerify: true });
    expect(ctx.onCommitSucceeded).toHaveBeenCalledOnce();
  });
});


describe("Git command availability", () => {
  it.each([
    ["git.commit", { staged: [], unstaged: [], untracked: [] }, "暂存区为空"],
    ["git.unstageAll", { staged: [] }, "暂存区为空"],
    ["git.stageAll", { unstaged: [], untracked: [] }, "没有待暂存"],
    ["git.stageAllTracked", { unstaged: [] }, "已跟踪"],
    ["git.stageAllUntracked", { untracked: [] }, "未跟踪"],
    ["git.cleanUntracked", { untracked: [] }, "未跟踪"],
    ["git.commitAmend", { has_head: false }, "尚无提交"],
    ["git.commitAmend", { operation: "merge" }, "当前 Git 操作"],
    ["git.commitAllAmend", { operation: "rebase" }, "当前 Git 操作"],
    ["git.undoCommit", { has_head: false }, "尚无提交"],
    ["git.stash", { staged: [], unstaged: [], untracked: [] }, "没有可储藏"],
    ["git.stashIncludeUntracked", { has_head: false }, "尚无提交"],
    ["git.stashIncludeUntracked", { unstaged: [], untracked: [] }, "没有可储藏的未暂存"],
    ["git.stashKeepIndex", { unstaged: [] }, "没有可储藏的未暂存"],
    ["git.continueOperation", { operation: null }, "没有可以"],
    ["git.abortOperation", { operation: "bisect" }, "没有可以"],
    ["git.mergeAbort", { operation: "rebase" }, "不匹配"],
    ["git.rebaseAbort", { operation: "merge" }, "不匹配"],
    ["git.cherryPickAbort", { operation: null }, "不匹配"],
    ["git.push", { detached: true }, "detached HEAD"],
    ["git.pull", { upstream: null }, "请先提交"],
    ["git.pullRebase", { operation: "rebase" }, "当前 Git 操作"],
  ] as const)("blocks %s for incompatible repository state", async (id, patch, reason) => {
    const { registry, ctx } = setup();
    ctx.status = { ...ctx.status!, ...patch } as RepoStatus;
    const result = matchCommands(registry.all(), id, ctx).find(m => m.command.id === id);
    expect(result?.disabledReason).toContain(reason);
    await expect(registry.execute(id, ctx)).rejects.toThrow(reason);
    expect(confirmGitCommand).not.toHaveBeenCalled();
  });

  it("allows workspace stash with only untracked files and keeps plain stash available for staged-only changes", () => {
    const { registry, ctx } = setup();
    const original = ctx.status!;
    ctx.status = {
      ...original,
      staged: [],
      unstaged: [],
      untracked: original.untracked,
    };
    expect(getCommandDisabledReason(registry.get("git.stashIncludeUntracked")!, ctx)).toBeUndefined();

    ctx.status = {
      ...original,
      untracked: [],
      unstaged: [],
    };
    expect(getCommandDisabledReason(registry.get("git.stashIncludeUntracked")!, ctx)).toContain("没有可储藏的未暂存");
    expect(getCommandDisabledReason(registry.get("git.stash")!, ctx)).toBeUndefined();
  });

  it.each(["git.stashPop", "git.stashPopLatest", "git.stashApplyLatest", "git.stashDropAll"])(
    "rejects %s without Stash, including legacy aliases", async id => {
      const { registry, ctx } = setup();
      ctx.stashCount = 0;
      await expect(registry.execute(id, ctx)).rejects.toThrow("没有 Stash");
      expect(api.stashPop).not.toHaveBeenCalled();
      expect(confirmGitCommand).not.toHaveBeenCalled();
    },
  );

  it.each(["git.commit", "git.commitAll", "git.continueOperation", "git.stashPop", "git.pull"])(
    "blocks %s with unresolved conflicts", async id => {
      const { registry, ctx } = setup();
      ctx.status = { ...ctx.status!, operation: "merge", unstaged: [{ ...ctx.status!.unstaged[0], status: "conflicted" }] };
      await expect(registry.execute(id, ctx)).rejects.toThrow("解决并暂存");
    },
  );

  it("keeps disabled commands searchable without a repository", () => {
    const { registry, ctx } = setup();
    const matches = matchCommands(registry.all(), "git.commit", { ...ctx, repoPath: null });
    expect(matches.find(m => m.command.id === "git.commit")?.disabledReason).toBe("请先打开 Git 仓库");
  });

  it("distinguishes cancelling a task from aborting a Git operation", async () => {
    const { registry, ctx } = setup();
    expect(registry.get("git.cancelOperation")!.enabled!(ctx)).toBe(false);
    ctx.operationRunning = true;
    expect(registry.get("git.cancelOperation")!.enabled!(ctx)).toBe(true);
    await expect(registry.execute("git.fetch", ctx)).rejects.toThrow("任务正在执行");
    expect(registry.get("git.viewHistory")!.enabled!(ctx)).toBe(true);
  });

  it.each(["merge", "rebase", "cherry_pick", "revert"])("allows continuing and aborting %s after staging conflicts", operation => {
    const { registry, ctx } = setup();
    ctx.status = { ...ctx.status!, operation };
    expect(registry.get("git.continueOperation")!.enabled!(ctx)).toBe(true);
    expect(registry.get("git.abortOperation")!.enabled!(ctx)).toBe(true);
  });

  it("lets the main commit entry open when only unstaged changes exist so all-changes stays reachable", () => {
    const { registry, ctx } = setup();
    ctx.status = { ...ctx.status!, staged: [] } as RepoStatus;
    ctx.hasChanges = true;
    expect(registry.get("git.commit")!.enabled!(ctx)).toBe(true);
    expect(registry.get("git.commitAmend")!.enabled!(ctx)).toBe(true);
  });

  it("lets the main stash entry open when only untracked files exist", () => {
    const { registry, ctx } = setup();
    ctx.status = { ...ctx.status!, staged: [], unstaged: [] } as RepoStatus;
    ctx.hasChanges = true;
    expect(getCommandDisabledReason(registry.get("git.stash")!, ctx)).toBeUndefined();
  });

  it("allows an empty-diff merge commit and a message-only amend", () => {
    const { registry, ctx } = setup();
    ctx.status = { ...ctx.status!, staged: [], unstaged: [], untracked: [], operation: "merge" };
    ctx.hasChanges = false;
    expect(registry.get("git.commit")!.enabled!(ctx)).toBe(true);
    expect(registry.get("git.commitAll")!.enabled!(ctx)).toBe(true);
    ctx.status.operation = null;
    expect(registry.get("git.commitAmend")!.enabled!(ctx)).toBe(true);
  });

  it("revalidates stale state before opening a confirmation", async () => {
    const { registry, ctx } = setup();
    ctx.revalidate = vi.fn(async current => ({ ...current, stashCount: 0 }));
    await expect(registry.execute("git.stashPopLatest", ctx)).rejects.toThrow("没有 Stash");
    expect(api.stashPop).not.toHaveBeenCalled();
    expect(confirmGitCommand).not.toHaveBeenCalled();
  });

  it("revalidates state after confirmation before writing", async () => {
    const { registry, ctx } = setup();
    let operation: string | null = null;
    ctx.revalidate = vi.fn(async current => ({ ...current, status: { ...current.status!, operation } }));
    confirmGitCommand.mockImplementationOnce(async () => { operation = "rebase"; return true; });
    await expect(registry.execute("git.commitStagedAmend", ctx)).rejects.toThrow("当前 Git 操作");
    expect(ctx.revalidate).toHaveBeenCalledTimes(2);
    expect(api.amend).not.toHaveBeenCalled();
  });
});

describe("keybinding backfill and menus", () => {
  it("only binds accelerators to registered commands, with no duplicate keys", () => {
    const { registry } = setup();
    const keys: string[] = [];
    for (const binding of keybindings) {
      expect(registry.get(binding.id), `${binding.id} 未注册`).toBeDefined();
      for (const key of binding.keys) {
        expect(keys, `${key} 被重复绑定`).not.toContain(key);
        keys.push(key);
      }
    }
  });

  it("derives every displayed hint from the binding table", () => {
    const { registry } = setup();
    const hints = buildKeybindingHints();
    for (const command of registry.all()) {
      const expected = hints.get(command.id);
      expect(command.keybindingHint).toBe(expected);
    }
    // 表里没有命令却声称自己是表里的命令时，说明 hint 又被手写回去了。
    for (const command of registry.all()) {
      if (command.keybindingHint) expect(hints.has(command.id)).toBe(true);
    }
  });

  it("builds the SCM menu from the same command definitions", () => {
    const { registry, ctx } = setup();
    const entries = buildMenuEntries(registry, ctx, "scm");
    const ids = entries.flatMap((entry) => (entry.kind === "command" ? [entry.id] : []));
    expect(ids).toContain("git.sync");
    expect(ids).toContain("git.push");
    expect(ids).toContain("git.fetch");
    expect(ids).not.toContain("git.commit");
    for (const id of ids) expect(registry.get(id), `${id} 未注册`).toBeDefined();
  });

  it("keeps only workspace stash in the commit menu", () => {
    const { registry, ctx } = setup();
    const entries = buildMenuEntries(registry, ctx, "commit");
    expect(entries).toEqual([
      expect.objectContaining({ kind: "command", id: "git.stashIncludeUntracked" }),
    ]);
  });

  it("reports the disabled reason on menu entries", () => {
    const { registry, ctx } = setup();
    ctx.status = { ...ctx.status!, staged: [], unstaged: [], untracked: [] };
    const entries = buildMenuEntries(registry, ctx, "commit");
    const stash = entries.find((entry) => entry.kind === "command" && entry.id === "git.stashIncludeUntracked");
    expect(stash?.kind === "command" && stash.disabledReason).toContain("没有可储藏");
  });
});
