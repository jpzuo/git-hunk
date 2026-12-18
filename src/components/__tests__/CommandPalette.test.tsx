// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette, type ActionLayerApi } from "../CommandPalette";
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
const render = async (
  open = true,
  renderAction?: (commandId: string, api: ActionLayerApi) => ReactNode,
) => {
  await act(async () => root.render(
    <CommandPalette open={open} registry={registry} ctx={ctx} onClose={onClose} onError={onError} renderAction={renderAction} />,
  ));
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
const dialogKey = async (key: string, init: KeyboardEventInit = {}) => {
  await act(async () => host.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init })));
};
const search = async (text: string) => {
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const openFilter = async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="按分类过滤"]')!.click());
};
const pickCategory = async (id: string) => {
  await openFilter();
  const item = host.querySelector<HTMLButtonElement>(`[data-palette-category="${id}"]`);
  expect(item, id).not.toBeNull();
  await act(async () => item!.click());
};
const clearFilter = async () => {
  await act(async () => host.querySelector<HTMLButtonElement>("[data-palette-active-filter]")!.click());
};
/** 一行主名 + 仅选中项展开的副标题/说明。 */
const rowLines = (row: Element) => [
  row.children[0].children[0].textContent,
  ...(row.children[1] ? Array.from(row.children[1].children).map(child => child.textContent) : []),
];

describe("single-column layout", () => {
  it.each([
    ["Git: Commit Staged (Amend) (使用暂存内容修改上次提交)", "使用暂存内容修改上次提交", "Git: Commit Staged (Amend)"],
    ["View: Search（搜索文件）", "搜索文件", "View: Search"],
    ["扩展操作", "扩展操作", "extension.action"],
  ])("expands the Chinese name, subtitle and detail only for the selection of %s", async (title, label, subtitle) => {
    registry.register(command("extension.action", { title, detail: "操作说明" }));
    await render();
    await pickCategory("other");
    const rows = options();
    expect(rows[0].getAttribute("aria-selected")).toBe("true");
    expect(rowLines(rows[0])).toEqual([label, subtitle, "操作说明"]);
  });

  it("keeps unselected rows to one line and moves the expansion with the selection", async () => {
    registry.register(
      command("extension.first", { title: "第一个操作", detail: "第一个说明" }),
      command("extension.second", { title: "第二个操作", detail: "第二个说明" }),
    );
    await render();
    await pickCategory("other");
    expect(options().map(rowLines)).toEqual([["第一个操作", "extension.first", "第一个说明"], ["第二个操作"]]);
    await key("ArrowDown");
    expect(options().map(rowLines)).toEqual([["第一个操作"], ["第二个操作", "extension.second", "第二个说明"]]);
  });

  it("has no permanent category rail or search-scope selector", async () => {
    registry.register(command("git.push", { paletteGroup: "remote" }));
    await render();
    expect(host.querySelector("nav")).toBeNull();
    expect(host.querySelector("select")).toBeNull();
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(host.querySelector('[data-testid="command-palette-columns"]')).toBeNull();
  });
});

describe("default list, search scope and filtering", () => {
  it("uses curated commands on first open and restores defaults on reopening", async () => {
    registry.register(command("git.push", { paletteGroup: "remote" }), command("workspace.open", { paletteGroup: "workspace" }), command("unrelated"));
    await render();
    expect(host.textContent).toContain("常用操作");
    expect(ids()).toEqual(["workspace.open", "git.push"]);
    await pickCategory("remote");
    expect(ids()).toEqual(["git.push"]);
    await search("push");
    expect(ids()).toEqual(["git.push"]);
    await render(false);
    await render();
    expect(host.querySelector("input")!.value).toBe("");
    expect(host.querySelector("[data-palette-active-filter]")).toBeNull();
    expect(host.textContent).toContain("常用操作");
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
    expect(host.textContent).toContain("最近使用");
    expect(host.textContent).not.toContain("常用操作");
  });

  it("searches every command by default and lets a category filter narrow the same query", async () => {
    registry.register(command("git.push", { paletteGroup: "remote" }), command("git.commit", { paletteGroup: "commits" }));
    await render();
    await search("git.commit");
    expect(ids()).toEqual(["git.commit"]);
    await pickCategory("remote");
    expect(ids()).toEqual([]);
    expect(host.textContent).toContain("没有匹配的操作");
    await pickCategory("commits");
    expect(ids()).toEqual(["git.commit"]);
    expect(host.textContent).toContain("提交与历史中的搜索结果");
    await search("");
    expect(ids()).toEqual(["git.commit"]);
    await clearFilter();
    expect(host.querySelector("[data-palette-active-filter]")).toBeNull();
    expect(host.textContent).toContain("常用操作");
  });

  it("preserves exact alias ranking globally and within a filtered category", async () => {
    registry.register(
      command("git.commit", { aliases: ["git.commitStaged"], paletteGroup: "commits" }),
      command("git.commitAmend", { aliases: ["git.commitStagedAmend"], paletteGroup: "changes" }),
    );
    recordCommandUse("git.commitAmend");
    await render();
    await search("git.commitStaged");
    expect(ids()).toEqual(["git.commit", "git.commitAmend"]);
    await pickCategory("changes");
    expect(ids()).toEqual(["git.commitAmend"]);
    await clearFilter();
    expect(ids()).toEqual(["git.commit", "git.commitAmend"]);
  });

  it("updates registered commands, drops an emptied category and keeps aria selection valid", async () => {
    registry.register(command("extension.first"));
    await render();
    await pickCategory("other");
    expect(ids()).toEqual(["extension.first"]);
    await act(async () => registry.register(command("extension.second")));
    expect(options()).toHaveLength(2);
    await key("ArrowDown");
    await act(async () => registry.unregister("extension.second"));
    expect(host.querySelector("input")!.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    await act(async () => registry.unregister("extension.first"));
    expect(host.querySelector("[data-palette-active-filter]")).toBeNull();
    await openFilter();
    expect(host.querySelector('[data-palette-category="other"]')).toBeNull();
  });
});

describe("availability and execution", () => {
  it("hides unavailable commands while browsing and exposes their reasons on demand", async () => {
    registry.register(command("git.stashPop", { paletteGroup: "stash", disabledReason: () => "当前没有 Stash 储藏记录" }));
    await render();
    await pickCategory("stash");
    expect(options()).toHaveLength(0);
    expect(host.textContent).toContain("当前没有可用操作");
    await click("查看不可用操作");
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
    expect(options()).toHaveLength(0);
    expect(host.textContent).not.toContain("取消正在执行的操作");
    await openFilter();
    expect(host.querySelector('[data-palette-category="remote"]')).toBeNull();
    await key("Escape");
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
  it("cycles the category filter with Alt+arrows without changing input, supports IME, and leaves Tab for controls", async () => {
    registry.register(command("workspace.open", { paletteGroup: "workspace" }));
    await render();
    await search("workspace");
    await key("ArrowDown", { altKey: true });
    expect(host.querySelector('[data-palette-active-filter="workspace"]')).not.toBeNull();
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

  it("hides the filter for help and find modes, and Escape works from palette controls", async () => {
    await render();
    await search("?");
    expect(host.textContent).toContain("前缀用法");
    expect(host.querySelector('[aria-label="按分类过滤"]')).toBeNull();
    await key("Enter");
    expect(onClose).not.toHaveBeenCalled();
    await search(":needle");
    expect(host.textContent).toContain("按 Enter 在当前文件或对比中查找「needle」");
    expect(host.querySelector('[aria-label="按分类过滤"]')).toBeNull();
    await search("");
    await act(async () => host.querySelector('[aria-label="按分类过滤"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes the category filter before closing the palette", async () => {
    registry.register(command("git.push", { paletteGroup: "remote" }));
    await render();
    await openFilter();
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    await key("Escape");
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await key("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("in-panel action layers and results", () => {
  it("opens a parameter layer without closing, then Esc walks back to the list with the query kept", async () => {
    registry.register(command("test.layer", { paletteLayer: true }));
    const renderAction = (commandId: string) => commandId === "test.layer" ? <div data-test-layer>参数层</div> : null;
    await render(true, renderAction);
    await search("test.layer");
    await key("Enter");
    expect(onClose).not.toHaveBeenCalled();
    expect(host.querySelector("[data-palette-action='test.layer']")).not.toBeNull();
    expect(host.textContent).toContain("参数层");
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    expect(host.querySelector("input")).toBeNull();
    await dialogKey("Escape");
    expect(onClose).not.toHaveBeenCalled();
    expect(host.querySelector("input")!.value).toBe("test.layer");
    await dialogKey("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows result message and next steps inside the panel", async () => {
    const next = vi.fn();
    registry.register(command("test.layer", { paletteLayer: true }));
    const renderAction = (commandId: string, api: ActionLayerApi) => commandId === "test.layer"
      ? <button type="button" onClick={() => api.finish("已经完成", [{ label: "下一步", primary: true, run: next }])}>finish</button>
      : null;
    await render(true, renderAction);
    await search("test.layer");
    await key("Enter");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-palette-action] button")!.click());
    const result = host.querySelector("[data-palette-result='success']")!;
    expect(result.textContent).toContain("已经完成");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => Array.from(result.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "下一步")!.click());
    expect(next).toHaveBeenCalledOnce();
    await dialogKey("Escape");
    expect(host.querySelector('[role="combobox"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps destructive confirmation inside the panel, focuses cancel, and executes once only after acceptance", async () => {
    const executed = vi.fn();
    let release: (() => void) | null = null;
    registry.register(command("test.confirm", {
      paletteConfirm: true,
      run: async current => {
        const accepted = await current.confirm!({
          title: "丢弃所选文件更改？",
          workspace: "/repo",
          paths: ["a.ts", "b.ts"],
          detail: "无法恢复",
        });
        if (!accepted) return;
        executed();
        await new Promise<void>(resolve => { release = resolve; });
      },
    }));
    await render();
    await search("test.confirm");
    await key("Enter");
    const dialog = host.querySelector<HTMLElement>('[data-palette-confirm]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("丢弃所选文件更改？");
    expect(dialog.textContent).toContain("a.ts");
    expect(dialog.textContent).toContain("b.ts");
    expect(dialog.textContent).toContain("无法恢复");
    expect(document.activeElement?.textContent).toBe("取消");
    // 默认焦点在取消：直接 Esc 只取消确认，不执行也不关闭面板。
    await dialogKey("Escape");
    expect(executed).not.toHaveBeenCalled();
    expect(host.querySelector('[data-palette-confirm]')).toBeNull();
    expect(host.querySelector('[role="combobox"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await key("Enter");
    const confirmButton = host.querySelector<HTMLButtonElement>('[data-palette-confirm] button:last-child')!;
    await act(async () => confirmButton.click());
    expect(executed).toHaveBeenCalledOnce();
    // 执行中的重复 Enter / 点击不能再次触发写入。
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    await act(async () => host.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(executed).toHaveBeenCalledOnce();
    await act(async () => release?.());
    await act(async () => {});
    expect(onClose).toHaveBeenCalledOnce();
  });
});
