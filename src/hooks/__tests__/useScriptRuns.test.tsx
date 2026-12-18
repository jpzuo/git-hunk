// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScriptRuns } from "../useScriptRuns";
import type { RepositoryApi } from "../../api";
import type { ScriptItem } from "../../types";

const events = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("../useTauriEvent", () => ({
  useTauriEvent: (name: string, handler: (event: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
  },
}));

const script: ScriptItem = {
  id: "node:.:package.json:dev",
  name: "dev",
  ecosystem: "node",
  source_label: "package.json",
  source_file: "package.json",
  cwd: ".",
  program: "pnpm",
  args: ["dev"],
  display_command: "pnpm dev",
  is_long_running: true,
};

type HookValue = ReturnType<typeof useScriptRuns>;

let host: HTMLDivElement;
let root: Root;
let current: HookValue;

function makeApi(): RepositoryApi {
  return {
    runScript: vi.fn(async (request: ScriptItem) => ({
      run_id: "run-1",
      workspace: "/proj/a",
      workdir: "/proj/a",
      script_id: request.id,
      name: request.name,
      cwd: request.cwd,
      display_command: request.display_command,
      status: "running",
      exit_code: null,
      started_at: 0,
    })),
    stopScript: vi.fn(async () => {}),
  } as unknown as RepositoryApi;
}

function Probe({ api, error }: { api: RepositoryApi; error: (reason: unknown) => void }) {
  current = useScriptRuns(api, error, () => {});
  return null;
}

function emit(name: "script://output" | "script://exit", payload: unknown) {
  events.handlers.get(name)?.({ payload });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  events.handlers.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderHook(api: RepositoryApi = makeApi()) {
  await act(async () => root.render(<Probe api={api} error={vi.fn()} />));
  return api;
}

describe("useScriptRuns 按工作区隔离", () => {
  it("只返回所属工作区的运行记录，并按工作区保存选中项", async () => {
    await renderHook();
    await act(async () => {
      emit("script://output", {
        run_id: "run-a",
        workspace: "/proj/a",
        stream: "stdout",
        chunk: "a\n",
      });
      emit("script://output", {
        run_id: "run-b",
        workspace: "/proj/b",
        stream: "stdout",
        chunk: "b\n",
      });
    });

    expect(current.runsForWorkspace("/proj/a").map((r) => r.run_id)).toEqual(["run-a"]);
    expect(current.runsForWorkspace("/proj/b").map((r) => r.run_id)).toEqual(["run-b"]);
    expect(current.runsForWorkspace("/proj/c")).toEqual([]);

    await act(async () => {
      current.setActiveRunForWorkspace("/proj/a", "run-a");
      current.setActiveRunForWorkspace("/proj/b", "run-b");
    });
    expect(current.activeRunForWorkspace("/proj/a")).toBe("run-a");
    expect(current.activeRunForWorkspace("/proj/b")).toBe("run-b");

    await act(async () => current.setActiveRunForWorkspace("/proj/a", null));
    expect(current.activeRunForWorkspace("/proj/a")).toBeNull();
    expect(current.activeRunForWorkspace("/proj/b")).toBe("run-b");
  });

  it("路径写法不同时仍按同一工作区处理", async () => {
    await renderHook();
    await act(async () => {
      emit("script://exit", {
        run_id: "run-win",
        workspace: "C:\\Proj\\A\\",
        exit_code: 0,
        success: true,
        stopped_by_user: false,
      });
    });
    expect(current.runsForWorkspace("c:/proj/a").map((r) => r.run_id)).toEqual(["run-win"]);
  });

  it("停止 run 只关闭对应记录，迟到事件不会让标签复活", async () => {
    const api = await renderHook();
    await act(async () => {
      emit("script://output", {
        run_id: "run-a",
        workspace: "/proj/a",
        stream: "stdout",
        chunk: "a\n",
      });
      emit("script://output", {
        run_id: "run-b",
        workspace: "/proj/b",
        stream: "stdout",
        chunk: "b\n",
      });
    });

    await act(async () => {
      await current.handleStopRun("run-a");
    });

    expect(api.stopScript).toHaveBeenCalledExactlyOnceWith("run-a");
    expect(current.runsForWorkspace("/proj/a")).toEqual([]);
    expect(current.runsForWorkspace("/proj/b").map((r) => r.run_id)).toEqual(["run-b"]);

    await act(async () => {
      emit("script://output", {
        run_id: "run-a",
        workspace: "/proj/a",
        stream: "stdout",
        chunk: "late output\n",
      });
      emit("script://exit", {
        run_id: "run-a",
        workspace: "/proj/a",
        exit_code: 0,
        success: false,
        stopped_by_user: true,
      });
    });

    expect(current.runsForWorkspace("/proj/a")).toEqual([]);
    expect(current.runsForWorkspace("/proj/b").map((r) => r.run_id)).toEqual(["run-b"]);
  });

  it("启动失败不会关闭其它运行的标签", async () => {
    const api = makeApi();
    (api.runScript as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    await renderHook(api);
    await act(async () => {
      emit("script://output", {
        run_id: "run-a",
        workspace: "/proj/a",
        stream: "stdout",
        chunk: "a\n",
      });
    });
    await act(async () => {
      await current.handleRunScript(script);
    });
    expect(current.runsForWorkspace("/proj/a").map((r) => r.run_id)).toEqual(["run-a"]);
  });
});
