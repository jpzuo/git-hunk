// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../CommandPalette";
import { CommandRegistry, type CommandContext } from "../../commands/registry";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("disabled command presentation", () => {
  it("shows the reason and blocks both clicks and Enter without closing", async () => {
    const run = vi.fn();
    const onClose = vi.fn();
    const registry = new CommandRegistry();
    registry.register({
      id: "git.stashPop", title: "弹出最新储藏", category: "Git", run,
      disabledReason: () => "当前没有 Stash 储藏记录",
    });
    await act(async () => root.render(<CommandPalette open registry={registry} ctx={{ repoPath: "/repo" } as CommandContext} onClose={onClose} onError={vi.fn()} />));
    const button = host.querySelector("button")!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain("当前没有 Stash 储藏记录");
    await act(async () => {
      button.click();
      host.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("updates availability when context changes", async () => {
    const registry = new CommandRegistry();
    registry.register({
      id: "git.stashPop", title: "弹出最新储藏", category: "Git", run: vi.fn(),
      disabledReason: ctx => ctx.stashCount ? undefined : "当前没有 Stash 储藏记录",
    });
    const render = (stashCount: number) => root.render(<CommandPalette open registry={registry} ctx={{ repoPath: "/repo", stashCount } as CommandContext} onClose={vi.fn()} onError={vi.fn()} />);
    await act(async () => render(0));
    expect(host.querySelector("button")!.disabled).toBe(true);
    await act(async () => render(1));
    expect(host.querySelector("button")!.disabled).toBe(false);
    expect(host.textContent).not.toContain("当前没有 Stash 储藏记录");
  });
});
