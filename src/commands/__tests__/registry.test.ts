import { describe, expect, it, vi } from "vitest";
import type { Command, CommandContext } from "../registry";
import { matchCommands } from "../registry";

function ctx(): CommandContext {
  return {
    repoPath: "/repo",
    hasChanges: true,
    refresh: vi.fn(async () => {}),
    reloadHistory: vi.fn(async () => {}),
    openDiff: vi.fn(),
    getCommitMessage: () => "",
    setCommitMessage: vi.fn(),
    showView: vi.fn(),
  };
}

function makeCommand(id: string, overrides: Partial<Command> = {}): Command {
  return {
    id,
    title: id,
    category: "Git",
    keywords: [],
    aliases: [],
    run: vi.fn(),
    ...overrides,
  };
}

describe("matchCommands layered scoring", () => {
  it("puts the exact ID match first when an alias is typed", () => {
    const commands = [
      makeCommand("git.commit", { aliases: ["git.commitStaged"] }),
      makeCommand("git.commitAmend", { aliases: ["git.commitStagedAmend"] }),
    ];
    const matches = matchCommands(commands, "git.commitStaged", ctx());
    expect(matches[0].command.id).toBe("git.commit");
    expect(matches[1].command.id).toBe("git.commitAmend");
  });

  it("ranks the primary command above its alias prefix", () => {
    const commands = [
      makeCommand("git.stashPop", { aliases: ["git.stashPopLatest"] }),
      makeCommand("git.stashApplyLatest"),
    ];
    const matches = matchCommands(commands, "git.stashPopLatest", ctx());
    expect(matches[0].command.id).toBe("git.stashPop");
  });

  it("does not let a title substring outrank an exact identifier", () => {
    const commands = [
      makeCommand("git.pull", { title: "Git: Pull" }),
      makeCommand("git.push", { title: "Git: Push and Pull helper" }),
    ];
    const matches = matchCommands(commands, "git.pull", ctx());
    expect(matches[0].command.id).toBe("git.pull");
  });

  it("ranks a title word-boundary match above a mid-word substring", () => {
    const commands = [
      makeCommand("git.pull", { title: "Git: Pull" }),
      makeCommand("git.other", { title: "Git: Plus Extra" }),
    ];
    const matches = matchCommands(commands, "pull", ctx());
    expect(matches[0].command.id).toBe("git.pull");
  });

  it("uses MRU to break ties at equal scores", () => {
    const commands = [
      makeCommand("git.a", { keywords: ["tie"] }),
      makeCommand("git.b", { keywords: ["tie"] }),
    ];
    const matches = matchCommands(commands, "tie", ctx(), { recent: ["git.b"] });
    expect(matches[0].command.id).toBe("git.b");
  });

  it("keeps disabled commands with their reason when a query is typed", () => {
    const commands = [
      makeCommand("git.stashPop", {
        disabledReason: () => "当前没有 Stash 储藏记录",
      }),
    ];
    const matches = matchCommands(commands, "stashPop", ctx());
    expect(matches).toHaveLength(1);
    expect(matches[0].disabledReason).toBe("当前没有 Stash 储藏记录");
  });

  it("hides hidden commands until their ID is typed", () => {
    const commands = [
      makeCommand("git.visible"),
      makeCommand("git.hidden", { hiddenInPalette: true }),
    ];
    const empty = matchCommands(commands, "", ctx());
    expect(empty).toHaveLength(1);
    expect(empty[0].command.id).toBe("git.visible");
    const typed = matchCommands(commands, "git.hidden", ctx());
    expect(typed).toHaveLength(1);
    expect(typed[0].command.id).toBe("git.hidden");
  });

  it("does not match a hidden command by fuzzy title alone", () => {
    const commands = [
      makeCommand("git.visible", { title: "Visible command" }),
      makeCommand("git.hidden", { title: "Hidden command", hiddenInPalette: true }),
    ];
    const matches = matchCommands(commands, "hi", ctx());
    expect(matches.some((match) => match.command.id === "git.hidden")).toBe(false);
  });

  it("treats a leading > prefix as a command query", () => {
    const commands = [makeCommand("git.sync")];
    expect(matchCommands(commands, ">git.sync", ctx())[0].command.id).toBe("git.sync");
  });
});