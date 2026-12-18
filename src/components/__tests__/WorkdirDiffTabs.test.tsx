// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditorTab } from "../../types";
import { MAX_LIVE_DIFF_EDITORS, WorkdirDiffTabs } from "../WorkdirDiffTabs";

let host: HTMLDivElement;
let root: Root;
const mount = (tabs: EditorTab[], activeId: string | null, renders: string[]) =>
  act(async () => root.render(
    <WorkdirDiffTabs tabs={tabs} activeId={activeId} render={tab => { renders.push(tab.id); return <div data-pane={tab.id}>{tab.id}</div>; }} />,
  ));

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

describe("WorkdirDiffTabs", () => {
  it("keeps inactive editor instances mounted and only toggles visibility", async () => {
    const tabs = ["a", "b"].map(id => ({ id, kind: "workdir-diff", path: `${id}.ts`, workdirArea: "unstaged" }) as EditorTab);
    const rendered: string[] = [];
    await mount(tabs, "a", rendered);
    const paneA = host.querySelector('[data-pane="a"]')!;
    const paneB = host.querySelector('[data-pane="b"]')!;
    const wrappers = [paneA.parentElement!, paneB.parentElement!];
    expect(wrappers[0].className).not.toContain("invisible");
    expect(wrappers[1].className).toContain("invisible");
    // Both the visible and hidden panes must constrain their child's flex height
    // so every mounted diff keeps a bounded, scrollable viewport.
    for (const wrapper of wrappers) {
      expect(wrapper.className).toContain("flex");
      expect(wrapper.className).toContain("flex-col");
      expect(wrapper.className).toContain("min-h-0");
      expect(wrapper.className).toContain("min-w-0");
    }

    await mount(tabs, "b", rendered);
    expect(host.querySelector('[data-pane="a"]')).toBe(paneA);
    expect(host.querySelector('[data-pane="b"]')).toBe(paneB);
    expect(paneB.parentElement!.className).not.toContain("invisible");
    expect(paneA.parentElement!.className).toContain("invisible");
  });

  it("unmounts the least recently used pane beyond the live bound", async () => {
    const tabs = Array.from({ length: MAX_LIVE_DIFF_EDITORS + 1 }, (_, i) => ({ id: `t${i}`, kind: "workdir-diff", path: `t${i}.ts` }) as EditorTab);
    await mount(tabs, `t${MAX_LIVE_DIFF_EDITORS}`, []);
    expect(host.querySelector('[data-pane="t0"]')).toBeNull();
    expect(host.querySelector(`[data-pane="t${MAX_LIVE_DIFF_EDITORS}"]`)).not.toBeNull();
    expect(host.querySelectorAll("[data-pane]").length).toBe(MAX_LIVE_DIFF_EDITORS);
  });

  it("drops panes for closed tabs", async () => {
    const tabs = ["a", "b"].map(id => ({ id, kind: "workdir-diff", path: `${id}.ts` }) as EditorTab);
    await mount(tabs, "b", []);
    await mount(tabs.filter(tab => tab.id === "b"), "b", []);
    expect(host.querySelector('[data-pane="a"]')).toBeNull();
    expect(host.querySelector('[data-pane="b"]')).not.toBeNull();
  });
});
