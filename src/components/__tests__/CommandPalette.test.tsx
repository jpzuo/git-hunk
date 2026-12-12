// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../CommandPalette";
import { CommandRegistry, type Command, type CommandContext } from "../../commands/registry";
import { recordCommandUse, resetRecentCommands } from "../../commands/mru";

let host: HTMLDivElement;
let root: Root;
let registry: CommandRegistry;
let ctx: CommandContext;
let onClose = vi.fn<() => void>();
let onError = vi.fn<(message: string) => void>();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView = vi.fn();
  resetRecentCommands();
  registry = new CommandRegistry();
  ctx = { repoPath: "/repo", stashCount: 0 } as CommandContext;
  onClose = vi.fn();
  onError = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const command = (id: string, overrides: Partial<Command> = {}): Command => ({
  id, title: id, category: "Git", run: vi.fn(), ...overrides,
});
const render = async (open = true) => {
  await act(async () => root.render(<CommandPalette open={open} registry={registry} ctx={ctx} onClose={onClose} onError={onError} />));
};
const options = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
const ids = () => options().map(item => item.id.replace("command-option-", ""));
const click = async (label: string) => {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent?.trim().startsWith(label));
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
};
const key = async (key: string, init: KeyboardEventInit = {}) => {
  await act(async () => host.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init })));
};
const search = async (text: string) => {
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const scopeToCategory = async () => {
  await act(async () => {
    const select = host.querySelector("select")!;
    select.value = "category";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("category browsing and search", () => {
  it.each([
    ["Git: Commit Staged (Amend) (使用暂存内容修改上次提交)", "使用暂存内容修改上次提交", "Git: Commit Staged (Amend)"],
    ["View: Search（搜索文件）", "搜索文件", "View: Search"],
    ["扩展操作", "扩展操作", "extension.action"],
  ])("shows Chinese above the command name for %s", async (title, label, subtitle) => {
    registry.register(command("extension.action", { title, detail: "操作说明" }));
    await render();
    await click("全部命令");
    const lines = options()[0].firstElementChild!.children;
    expect(Array.from(lines).map(line => line.textContent)).toEqual([label, subtitle, "操作说明"]);
  });

  it("uses curated commands on first open and restores defaults on reopening", async () => {
    registry.register(command("git.push", { paletteGroup: "remote" }), command("workspace.open", { paletteGroup: "workspace" }), command("unrelated"));
    await render();
    expect(host.textContent).toContain("常用命令");
    expect(ids()).toEqual(["workspace.open", "git.push"]);
    await click("远程同步");
    await scopeToCategory();
    await search("push");
    await render(false);
    await render();
    expect(host.querySelector("input")!.value).toBe("");
    expect(host.querySelector("select")!.value).toBe("all");
    expect(host.querySelector('[data-palette-category="recent"]')!.getAttribute("aria-current")).toBe("true");
  });

  it("limits recent commands to ten, resolves old aliases and ignores deleted commands", async () => {
    for (let index = 0; index < 12; index++) {
      const id = "test." + index;
      registry.register(command(id, { aliases: index === 11 ? ["old.last"] : [] }));
      recordCommandUse(index === 11 ? "old.last" : id);
    }
    recordCommandUse("deleted");
    await render();
    expect(ids()).toEqual(Array.from({ length: 10 }, (_, index) => "test." + (11 - index)));
    expect(host.textContent).not.toContain("常用命令");
  });

  it("keeps category selection during global search and restores it after clearing", async () => {
    registry.register(command("git.push", { paletteGroup: "remote" }), command("git.commit", { paletteGroup: "commits" }));
    await render();
    await click("远程同步");
    expect(ids()).toEqual(["git.push"]);
    await search("git.commit");
    expect(ids()).toEqual(["git.commit"]);
    expect(host.textContent).toContain("全部命令中的搜索结果");
    expect(host.querySelector('[data-palette-category="remote"]')!.getAttribute("aria-current")).toBe("true");
    await scopeToCategory();
    expect(ids()).toEqual([]);
    expect(host.textContent).toContain("没有匹配的命令");
    await click("提交与历史");
    expect(ids()).toEqual(["git.commit"]);
    await search("");
    expect(ids()).toEqual(["git.commit"]);
  });

  it("scopes recent and all shortcuts and preserves exact alias ranking", async () => {
    registry.register(command("git.commit", { aliases: ["git.commitStaged"] }), command("git.commitAmend", { aliases: ["git.commitStagedAmend"] }));
    recordCommandUse("git.commitAmend");
    await render();
    await search("git.commitStaged");
    expect(ids()).toEqual(["git.commit", "git.commitAmend"]);
    await scopeToCategory();
    expect(ids()).toEqual(["git.commitAmend"]);
    await click("全部命令");
    expect(ids()).toEqual(["git.commit", "git.commitAmend"]);
  });

  it("updates registered commands, removes an empty fallback group and keeps aria selection valid", async () => {
    registry.register(command("extension.first"));
    await render();
    await click("其他");
    expect(ids()).toEqual(["extension.first"]);
    await act(async () => registry.register(command("extension.second")));
    expect(options()).toHaveLength(2);
    await key("ArrowDown");
    await act(async () => registry.unregister("extension.second"));
    expect(host.querySelector("input")!.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    await act(async () => registry.unregister("extension.first"));
    expect(host.querySelector('[data-palette-category="other"]')).toBeNull();
    expect(host.querySelector("input")!.hasAttribute("aria-activedescendant")).toBe(false);
  });
});

describe("availability and execution", () => {
  it("hides unavailable commands while browsing and exposes their reasons on demand", async () => {
    registry.register(command("git.stashPop", { paletteGroup: "stash", disabledReason: () => "当前没有 Stash 储藏记录" }));
    await render();
    await click("全部命令");
    expect(options()).toHaveLength(0);
    expect(host.textContent).toContain("当前分类没有可用命令");
    await click("查看不可用命令");
    expect(options()[0].disabled).toBe(true);
    expect(options()[0].textContent).toContain("当前没有 Stash 储藏记录");
    await act(async () => options()[0].click());
    await key("Enter");
    expect(registry.get("git.stashPop")!.run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows disabled search results and updates them when repository context changes", async () => {
    registry.register(command("git.stashPop", { disabledReason: ctx => ctx.stashCount ? undefined : "没有储藏" }));
    await render();
    await search("git.stashPop");
    expect(options()[0].disabled).toBe(true);
    await key("Enter");
    expect(onClose).not.toHaveBeenCalled();
    ctx = { ...ctx, stashCount: 1 };
    await render();
    expect(options()[0].disabled).toBe(false);
    await key("Enter");
    expect(registry.get("git.stashPop")!.run).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("rechecks availability immediately before execution", async () => {
    let available = true;
    const run = vi.fn();
    registry.register(command("workspace.open", { run, enabled: () => available }));
    await render();
    available = false;
    await key("Enter");
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("reports failures and ignores cancellation errors", async () => {
    registry.register(command("workspace.open", { run: () => { throw new Error("operation failed"); } }));
    await render();
    await key("Enter");
    expect(onError).toHaveBeenCalledWith("operation failed");
  });

  it("only presents task cancellation in status while running and in explicit searches", async () => {
    registry.register(command("git.cancelOperation", { paletteGroup: "remote", title: "Git: Cancel Running Operation (取消正在执行的操作)" }));
    await render();
    await click("全部命令");
    expect(options()).toHaveLength(0);
    expect(host.textContent).not.toContain("取消正在执行的操作");
    ctx = { ...ctx, operationRunning: true };
    await render();
    expect(host.textContent).toContain("Git 任务正在执行");
    expect(options()).toHaveLength(0);
    await search("git.cancelOperation");
    expect(ids()).toEqual(["git.cancelOperation"]);
    await click("取消正在执行的操作");
    expect(registry.get("git.cancelOperation")!.run).toHaveBeenCalledOnce();
  });
});

describe("keyboard and special modes", () => {
  it("switches categories with Alt+arrows without changing input, supports IME, and leaves Tab for controls", async () => {
    registry.register(command("workspace.open", { paletteGroup: "workspace" }));
    await render();
    await search("workspace");
    await key("ArrowDown", { altKey: true });
    expect(host.querySelector('[data-palette-category="all"]')!.getAttribute("aria-current")).toBe("true");
    expect(host.querySelector("input")!.value).toBe("workspace");
    await key("Enter", { isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      host.querySelector("input")!.focus();
      const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      host.querySelector("input")!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    await key("Enter");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("hides categories for help and find modes, and Escape works from category controls", async () => {
    await render();
    await search("?");
    expect(host.textContent).toContain("前缀用法");
    expect(host.querySelector("nav")).toBeNull();
    await key("Enter");
    expect(onClose).not.toHaveBeenCalled();
    await search(":needle");
    expect(host.textContent).toContain("按 Enter 在当前文件或对比中查找「needle」");
    expect(host.querySelector("nav")).toBeNull();
    await search("");
    await act(async () => host.querySelector("nav button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
