// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScriptRuns } from "../../hooks/useScriptRuns";
import type { RepositoryApi } from "../../api";
import type { ScriptItem } from "../../types";

const events = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("../../hooks/useTauriEvent", () => ({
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

function emitExit(payload: unknown) {
  events.handlers.get("script://exit")?.({ payload });
}

function runIds(): string[] {
  return current.runsForWorkspace("/proj/a").map((item) => item.run_id);
}

async function startRunning() {
  await act(async () => {
    await current.handleRunScript(script);
  });
  expect(runIds()).toEqual(["run-1"]);
}

async function renderHook(api: RepositoryApi, onError: (reason: unknown) => void = vi.fn()) {
  await act(async () => {
    root.render(<Probe api={api} error={onError} />);
  });
  return onError;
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

describe("useScriptRuns 关闭运行中的脚本标签", () => {
  it("关闭运行中脚本会等待 stopScript 成功后才移除标签", async () => {
    const api = makeApi();
    let releaseStop!: () => void;
    const pendingStop = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    (api.stopScript as ReturnType<typeof vi.fn>).mockReturnValueOnce(pendingStop);
    await renderHook(api);
    await startRunning();

    let closing!: Promise<void>;
    await act(async () => {
      closing = current.handleCloseScriptRunTab("run-1");
    });

    expect(api.stopScript).toHaveBeenCalledExactlyOnceWith("run-1");
    // 后端尚未确认停止：标签必须保留，避免 dev server 等后台服务成为孤儿进程。
    expect(runIds()).toEqual(["run-1"]);

    await act(async () => {
      releaseStop();
      await closing;
    });

    expect(runIds()).toEqual([]);
  });

  it("stopScript 失败时保留运行标签、通过 onError 汇报且之后可以重试关闭", async () => {
    const api = makeApi();
    const stopError = new Error("stop failed");
    (api.stopScript as ReturnType<typeof vi.fn>).mockRejectedValueOnce(stopError);
    const onError = await renderHook(api);
    await startRunning();

    await act(async () => {
      // 关闭动作自身 resolve，不向事件处理器抛出 rejection。
      await current.handleCloseScriptRunTab("run-1");
    });

    expect(api.stopScript).toHaveBeenCalledExactlyOnceWith("run-1");
    expect(onError).toHaveBeenCalledExactlyOnceWith(stopError);
    expect(runIds()).toEqual(["run-1"]);

    // 失败不锁死：再次关闭时重新调用 stopScript，成功后移除标签。
    await act(async () => {
      await current.handleCloseScriptRunTab("run-1");
    });
    expect(api.stopScript).toHaveBeenCalledTimes(2);
    expect(runIds()).toEqual([]);
  });

  it("已结束的脚本标签直接关闭，不再额外调用 stopScript", async () => {
    const api = makeApi();
    await renderHook(api);
    await startRunning();
    await act(async () => {
      emitExit({
        run_id: "run-1",
        workspace: "/proj/a",
        exit_code: 0,
        success: true,
        stopped_by_user: false,
      });
    });
    expect(current.runsForWorkspace("/proj/a")[0]?.status).toBe("success");

    await act(async () => {
      await current.handleCloseScriptRunTab("run-1");
    });

    expect(api.stopScript).not.toHaveBeenCalled();
    expect(runIds()).toEqual([]);
  });

  it("等待停止期间重复关闭只调用一次 stopScript，完成后只关闭一次", async () => {
    const api = makeApi();
    let releaseStop!: () => void;
    const pendingStop = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    (api.stopScript as ReturnType<typeof vi.fn>).mockReturnValueOnce(pendingStop);
    await renderHook(api);
    await startRunning();

    let first!: Promise<void>;
    await act(async () => {
      first = current.handleCloseScriptRunTab("run-1");
    });
    await act(async () => {
      await current.handleCloseScriptRunTab("run-1");
    });
    expect(api.stopScript).toHaveBeenCalledTimes(1);
    expect(runIds()).toEqual(["run-1"]);

    await act(async () => {
      releaseStop();
      await first;
    });
    expect(runIds()).toEqual([]);
  });
});
