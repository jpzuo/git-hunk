// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommitSnapshotTree, type SnapshotTreeState } from "../CommitSnapshotTree";
import type { CommitTreeEntry } from "../../historyTypes";

const { commitTree, isCurrent } = vi.hoisted(() => ({ commitTree: vi.fn(), isCurrent: vi.fn(() => true) }));
vi.mock("../../api", () => ({ createApi: () => ({ commitTree, isCurrent }) }));
let host: HTMLDivElement;
let root: Root;
const entry = (path: string, kind: CommitTreeEntry["kind"] = "blob"): CommitTreeEntry => ({ name: path.split("/").pop()!, path, kind, oid: "a".repeat(40), file_mode: kind === "tree" ? 0o040000 : 0o100644 });
const state = (): SnapshotTreeState => ({ directories: new Map(), expanded: new Set() });
const button = (name: string) => Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim().endsWith(name))!;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  commitTree.mockReset(); isCurrent.mockReturnValue(true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("loads directories lazily, retains expansion across reopening and displays submodule OIDs", async () => {
  const cached = state(); const onSelectFile = vi.fn();
  commitTree.mockImplementation(async (_oid, path) => path ? [entry("src/unchanged.ts")] : [entry("src", "tree"), entry("module", "gitlink")]);
  const render = (key: string) => <CommitSnapshotTree key={key} workdir="/repo" oid="commit-a" state={cached} selectedPath={null} onSelectFile={onSelectFile} />;
  await act(async () => root.render(render("first")));
  expect(commitTree.mock.calls).toEqual([["commit-a", ""]]);
  expect(host.textContent).toContain("子模块 aaaaaaa");
  expect(button("module子模块 aaaaaaa").disabled).toBe(true);
  await act(async () => button("src").click());
  expect(commitTree.mock.calls).toEqual([["commit-a", ""], ["commit-a", "src"]]);
  await act(async () => button("unchanged.ts").click());
  expect(onSelectFile).toHaveBeenCalledWith("src/unchanged.ts");
  await act(async () => root.render(render("reopened")));
  expect(host.textContent).toContain("unchanged.ts");
  expect(commitTree).toHaveBeenCalledTimes(2);
});

it("retries failed directory loads and renders an empty snapshot", async () => {
  commitTree.mockRejectedValueOnce(new Error("missing tree")).mockResolvedValueOnce([]);
  await act(async () => root.render(<CommitSnapshotTree workdir="/repo" oid="a" state={state()} selectedPath={null} onSelectFile={vi.fn()} />));
  expect(host.textContent).toContain("missing tree");
  await act(async () => button("重试").click());
  expect(host.textContent).toContain("该提交的项目快照为空");
});

it("ignores a delayed directory response after switching commits", async () => {
  let finish!: (entries: CommitTreeEntry[]) => void;
  const oldState = state();
  commitTree.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([entry("new.txt")]);
  await act(async () => root.render(<CommitSnapshotTree key="a" workdir="/repo" oid="a" state={oldState} selectedPath={null} onSelectFile={vi.fn()} />));
  await act(async () => root.render(<CommitSnapshotTree key="b" workdir="/repo" oid="b" state={state()} selectedPath={null} onSelectFile={vi.fn()} />));
  await act(async () => finish([entry("stale.txt")]));
  expect(host.textContent).toContain("new.txt");
  expect(host.textContent).not.toContain("stale.txt");
  expect(oldState.directories.size).toBe(0);
});

it("does not cache a response from a workspace that is no longer current", async () => {
  let finish!: (entries: CommitTreeEntry[]) => void; const cached = state();
  commitTree.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<CommitSnapshotTree workdir="/old" oid="a" state={cached} selectedPath={null} onSelectFile={vi.fn()} />));
  isCurrent.mockReturnValue(false);
  await act(async () => finish([entry("stale.txt")]));
  expect(host.textContent).not.toContain("stale.txt");
  expect(cached.directories.size).toBe(0);
});
