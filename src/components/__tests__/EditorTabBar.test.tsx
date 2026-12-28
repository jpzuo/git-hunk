// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorTabBar } from "../EditorTabBar";
import type { EditorTab } from "../../types";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const noop = () => {};
function render(props: Partial<Parameters<typeof EditorTabBar>[0]> = {}) {
  return act(async () => root.render(
    <EditorTabBar
      tabs={[]}
      activeTabId={null}
      onSelectTab={noop}
      onCloseTab={noop}
      onCreateUntitled={noop}
      {...props}
    />,
  ));
}

describe("EditorTabBar 空白区域双击", () => {
  it("没有打开文件时仍保留标签栏，双击空白处创建临时文件", async () => {
    const onCreateUntitled = vi.fn();
    await render({ onCreateUntitled });
    const bar = host.querySelector<HTMLElement>("[data-editor-tab-bar]")!;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain("双击标签栏空白处新建临时文件");
    await act(async () => {
      bar.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    expect(onCreateUntitled).toHaveBeenCalledTimes(1);
  });

  it("已有标签时，双击空白区创建，双击标签或关闭按钮不会创建", async () => {
    const onCreateUntitled = vi.fn();
    const tabs: EditorTab[] = [
      { id: "preview:a.ts", kind: "preview", title: "a.ts", path: "a.ts" },
      { id: "preview:b.ts", kind: "preview", title: "b.ts", path: "b.ts" },
    ];
    await render({ tabs, onCreateUntitled });
    const bar = host.querySelector<HTMLElement>("[data-editor-tab-bar]")!;
    const tab = host.querySelector<HTMLElement>('[data-tab-id="preview:a.ts"]')!;
    const close = tab.querySelector<HTMLButtonElement>("button")!;

    await act(async () => {
      tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      close.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    expect(onCreateUntitled).not.toHaveBeenCalled();

    await act(async () => {
      bar.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    expect(onCreateUntitled).toHaveBeenCalledTimes(1);
  });

  it("未提供创建回调且没有标签时保持不渲染", async () => {
    await render({ onCreateUntitled: undefined });
    expect(host.querySelector("[data-editor-tab-bar]")).toBeNull();
  });
});
