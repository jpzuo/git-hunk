// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminals } from "../../hooks/useTerminals";
import type { RepositoryApi } from "../../api";
import type { TerminalSession } from "../../types";

const events = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("../../hooks/useTauriEvent", () => ({
  useTauriEvent: (name: string, handler: (event: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
  },
}));

const terminalSession: TerminalSession = {
  terminal_id: "terminal-1",
  workspace: "/proj/a",
  cwd: "/proj/a",
  title: "终端 1",
};

type HookValue = ReturnType<typeof useTerminals>;

let host: HTMLDivElement;
let root: Root;
let current: HookValue;

function makeApi(initial: TerminalSession[] = []): RepositoryApi {
  return {
    listTerminals: vi.fn(async () => initial),
    createTerminal: vi.fn(async () => terminalSession),
    closeTerminal: vi.fn(async () => {}),
  } as unknown as RepositoryApi;
}

function Probe({ api, error }: { api: RepositoryApi; error: (reason: unknown) => void }) {
  current = useTerminals(api, "/proj/a", error);
  return null;
}

function terminalIds(): string[] {
  return current.terminals.map((item) => item.terminal_id);
}

async function renderHook(api: RepositoryApi, onError: (reason: unknown) => void = vi.fn()) {
  await act(async () => {
    root.render(<Probe api={api} error={onError} />);
  });
  await act(async () => {
    await current.openTerminal();
  });
  expect(terminalIds()).toEqual(["terminal-1"]);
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

describe("useTerminals 关闭终端标签", () => {
  it("关闭终端会等待 closeTerminal 成功后才移除终端标签", async () => {
    const api = makeApi();
    let releaseClose!: () => void;
    const pendingClose = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    (api.closeTerminal as ReturnType<typeof vi.fn>).mockReturnValueOnce(pendingClose);
    await renderHook(api);

    let closing!: Promise<void>;
    await act(async () => {
      closing = current.closeTerminal("terminal-1");
    });

    expect(api.closeTerminal).toHaveBeenCalledExactlyOnceWith("terminal-1");
    // 后端尚未确认结束终端进程树：标签必须保留，避免终端里启动的服务成为孤儿。
    expect(terminalIds()).toEqual(["terminal-1"]);

    await act(async () => {
      releaseClose();
      await closing;
    });

    expect(terminalIds()).toEqual([]);
  });

  it("closeTerminal 失败时保留终端标签，通过 onError 汇报且之后可以重试关闭", async () => {
    const api = makeApi();
    const closeError = new Error("close failed");
    (api.closeTerminal as ReturnType<typeof vi.fn>).mockRejectedValueOnce(closeError);
    const onError = await renderHook(api);

    await act(async () => {
      // 关闭动作自身 resolve，不向事件处理器抛出 rejection。
      await current.closeTerminal("terminal-1");
    });

    expect(api.closeTerminal).toHaveBeenCalledExactlyOnceWith("terminal-1");
    expect(onError).toHaveBeenCalledExactlyOnceWith(closeError);
    expect(terminalIds()).toEqual(["terminal-1"]);

    await act(async () => {
      await current.closeTerminal("terminal-1");
    });
    expect(api.closeTerminal).toHaveBeenCalledTimes(2);
    expect(terminalIds()).toEqual([]);
  });

  it("关闭请求进行中重复点击只调用一次 closeTerminal，完成后移除标签", async () => {
    const api = makeApi();
    let releaseClose!: () => void;
    const pendingClose = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    (api.closeTerminal as ReturnType<typeof vi.fn>).mockReturnValueOnce(pendingClose);
    await renderHook(api);

    let first!: Promise<void>;
    await act(async () => {
      first = current.closeTerminal("terminal-1");
    });
    await act(async () => {
      await current.closeTerminal("terminal-1");
    });
    expect(api.closeTerminal).toHaveBeenCalledTimes(1);
    expect(terminalIds()).toEqual(["terminal-1"]);

    await act(async () => {
      releaseClose();
      await first;
    });
    expect(terminalIds()).toEqual([]);
  });

  it("关闭当前激活的终端后，成功后切换到同工作区的另一个终端", async () => {
    const secondTerminal: TerminalSession = {
      ...terminalSession,
      terminal_id: "terminal-2",
      title: "终端 2",
    };
    const api = makeApi([terminalSession, secondTerminal]);
    await act(async () => {
      root.render(<Probe api={api} error={vi.fn()} />);
    });
    await act(async () => {
      current.selectTerminal("terminal-1");
    });
    expect(terminalIds()).toEqual(["terminal-1", "terminal-2"]);
    expect(current.activeTerminalId).toBe("terminal-1");

    await act(async () => {
      await current.closeTerminal("terminal-1");
    });

    expect(terminalIds()).toEqual(["terminal-2"]);
    expect(current.activeTerminalId).toBe("terminal-2");
  });
});
