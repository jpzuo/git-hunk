// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentModel } from "../../documents/store";
import type { ImportResolution } from "../../types";
import { useImportNavigation, type ImportImporter } from "../useImportNavigation";

const apiState = vi.hoisted(() => ({
  isCurrent: vi.fn(() => true),
  resolveImport: vi.fn(),
  /** When true, createApi returns a session-bound client like the real API. */
  sessioned: false,
  generation: 1,
}));

vi.mock("../../api", () => ({
  createApi: () => {
    if (!apiState.sessioned) return apiState;
    const captured = apiState.generation;
    return {
      isCurrent: () => apiState.generation === captured,
      resolveImport: apiState.resolveImport,
    };
  },
}));

const doc = { key: "/ws/src/source.ts", workspace: "/ws", path: "src/source.ts" } as DocumentModel;
let host: HTMLDivElement;
let root: Root;
let activate: ((specifier: string) => void) | undefined;

function Harness(props: {
  workspace?: string | null;
  document?: ImportImporter | null;
  openImport?: (path: string) => void;
  showToast?: (kind: "info" | "error", text: string) => void;
}) {
  activate = useImportNavigation(
    props.workspace === undefined ? "/ws" : props.workspace,
    props.document === undefined ? doc : props.document,
    props.openImport,
    props.showToast,
  );
  return null;
}

async function render(props: Parameters<typeof Harness>[0] = {}) {
  await act(async () => {
    root.render(<Harness {...props} />);
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  apiState.isCurrent.mockReturnValue(true);
  apiState.resolveImport.mockReset();
  apiState.sessioned = false;
  apiState.generation = 1;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  activate = undefined;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("useImportNavigation", () => {
  it("resolves with the in-memory document path and opens the returned workspace path", async () => {
    const openImport = vi.fn();
    apiState.resolveImport.mockResolvedValue({ status: "resolved", path: "src/target.ts" } satisfies ImportResolution);
    await render({ openImport });

    await act(async () => { activate?.("./target"); });

    expect(apiState.resolveImport).toHaveBeenCalledWith("src/source.ts", "./target");
    expect(openImport).toHaveBeenCalledWith("src/target.ts");
  });

  it("distinguishes external packages and unresolved local paths in user feedback", async () => {
    const openImport = vi.fn();
    const showToast = vi.fn();
    apiState.resolveImport
      .mockResolvedValueOnce({ status: "external" } satisfies ImportResolution)
      .mockResolvedValueOnce({ status: "unresolved", reason: "not_found" } satisfies ImportResolution)
      .mockResolvedValueOnce({ status: "unresolved", reason: "outside_workspace" } satisfies ImportResolution)
      .mockRejectedValueOnce(new Error("backend unavailable"));
    await render({ openImport, showToast });

    await act(async () => { activate?.("react"); });
    await act(async () => { activate?.("./missing"); });
    await act(async () => { activate?.("../../outside"); });
    await act(async () => { activate?.("./explodes"); });

    expect(openImport).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenNthCalledWith(1, "info", "“react” 不是当前工作区内的文件，无法跳转。");
    expect(showToast).toHaveBeenNthCalledWith(2, "error", "无法解析导入路径 “./missing”：未找到对应的本地文件。");
    expect(showToast).toHaveBeenNthCalledWith(3, "error", "无法解析导入路径 “../../outside”：目标位于当前工作区之外。");
    expect(showToast).toHaveBeenNthCalledWith(4, "error", "解析导入路径失败：backend unavailable");
  });

  it("keeps only the latest request when resolutions finish out of order", async () => {
    const openImport = vi.fn();
    const first = deferred<ImportResolution>();
    const second = deferred<ImportResolution>();
    apiState.resolveImport
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render({ openImport });

    await act(async () => { activate?.("./first"); });
    await act(async () => { activate?.("./second"); });
    await act(async () => {
      second.resolve({ status: "resolved", path: "src/second.ts" });
      await second.promise;
    });
    await act(async () => {
      first.resolve({ status: "resolved", path: "src/first.ts" });
      await first.promise;
    });

    expect(openImport).toHaveBeenCalledTimes(1);
    expect(openImport).toHaveBeenCalledWith("src/second.ts");
  });

  it("drops a pending result after unmount or after the workspace becomes stale", async () => {
    const openImport = vi.fn();
    const unresolved = deferred<ImportResolution>();
    const stale = deferred<ImportResolution>();
    apiState.resolveImport
      .mockReturnValueOnce(unresolved.promise)
      .mockReturnValueOnce(stale.promise);
    await render({ openImport });

    await act(async () => { activate?.("./unmounting"); });
    await act(async () => root.unmount());
    await act(async () => {
      unresolved.resolve({ status: "resolved", path: "src/never.ts" });
      await unresolved.promise;
    });
    expect(openImport).not.toHaveBeenCalled();

    root = createRoot(host);
    await render({ openImport });
    await act(async () => { activate?.("./stale"); });
    apiState.isCurrent.mockReturnValue(false);
    await act(async () => {
      stale.resolve({ status: "resolved", path: "src/stale.ts" });
      await stale.promise;
    });
    expect(openImport).not.toHaveBeenCalled();
  });

  it("captures the workspace session for each activation instead of freezing the mount-time generation", async () => {
    apiState.sessioned = true;
    apiState.generation = 1;
    const openImport = vi.fn();
    apiState.resolveImport.mockResolvedValue({ status: "resolved", path: "src/target.ts" } satisfies ImportResolution);
    await render({ openImport });

    // The same workspace was re-activated (switch away and back) while this
    // hook instance stayed mounted; a mount-time session capture is now stale.
    apiState.generation = 2;
    await act(async () => { activate?.("./target"); });
    await act(async () => { await Promise.resolve(); });

    expect(apiState.resolveImport).toHaveBeenCalledWith("src/source.ts", "./target");
    expect(openImport).toHaveBeenCalledWith("src/target.ts");
  });

  it("still drops a result when the workspace session changes while a request is in flight", async () => {
    apiState.sessioned = true;
    apiState.generation = 1;
    const openImport = vi.fn();
    const pending = deferred<ImportResolution>();
    apiState.resolveImport.mockReturnValueOnce(pending.promise);
    await render({ openImport });

    await act(async () => { activate?.("./slow"); });
    apiState.generation = 2;
    await act(async () => {
      pending.resolve({ status: "resolved", path: "src/never.ts" });
      await pending.promise;
    });
    expect(openImport).not.toHaveBeenCalled();
  });

  it("accepts a lightweight importer ({ key, path }) without a full editable document", async () => {
    const openImport = vi.fn();
    apiState.resolveImport.mockResolvedValue({ status: "resolved", path: "src/target.ts" } satisfies ImportResolution);
    await render({ openImport, document: { key: "/ws/src/view.ts", path: "src/view.ts" } as DocumentModel });

    await act(async () => { activate?.("./target"); });
    expect(apiState.resolveImport).toHaveBeenCalledWith("src/view.ts", "./target");
    expect(openImport).toHaveBeenCalledWith("src/target.ts");
  });

  it("exposes no activation callback when the surface intentionally has no opener", async () => {
    await render({ document: null });
    expect(activate).toBeUndefined();
    await render({ openImport: undefined });
    expect(activate).toBeUndefined();
    await render({ workspace: null, openImport: vi.fn() });
    expect(activate).toBeUndefined();
  });
});
