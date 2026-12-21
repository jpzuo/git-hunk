// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickPick } from "../QuickPick";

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

describe("QuickPick request completion", () => {
  it.each(["click", "Enter"])("selects a value by %s without cancelling the request first", async method => {
    let settle!: (value: string | null) => void;
    const result = new Promise<string | null>(resolve => { settle = resolve; });
    await act(async () => root.render(<QuickPick open items={[{ id: "upstream", label: "upstream" }]}
      onSelect={item => settle(item.id)} onClose={() => settle(null)} />));
    await act(async () => {
      if (method === "click") host.querySelector("button")!.click();
      else host.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect(result).resolves.toBe("upstream");
  });

  it("submits free text without cancelling the request first", async () => {
    let settle!: (value: string | null) => void;
    const result = new Promise<string | null>(resolve => { settle = resolve; });
    await act(async () => root.render(<QuickPick open items={[]} allowFreeText
      onSelect={item => settle(item.id)} onSubmit={value => settle(value)} onClose={() => settle(null)} />));
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "  topic/new  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await expect(result).resolves.toBe("topic/new");
  });

  it("submits the typed value when it only matches an existing item by prefix", async () => {
    const onSubmit = vi.fn();
    const onSelect = vi.fn();
    await act(async () => root.render(<QuickPick open items={[{ id: "v1.0", label: "v1.0" }]} allowFreeText
      onSelect={onSelect} onSubmit={onSubmit} onClose={() => {}} />));
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "v1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("v1");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("cancels on Escape without selecting a value", async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    await act(async () => root.render(<QuickPick open items={[{ id: "upstream", label: "upstream" }]}
      onSelect={onSelect} onClose={onClose} />));
    await act(async () => host.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });
});
