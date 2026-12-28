// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScriptRunnerConsole } from "../ScriptRunnerConsole";
import type { ScriptItem, ScriptRunRecord } from "../../types";
import type { TerminalRecord } from "../../hooks/useTerminals";

vi.mock("../TerminalView", () => ({
  TerminalView: ({ terminal }: { terminal: { title: string } }) => (
    <div data-test-terminal>{terminal.title}</div>
  ),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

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

function run(runId: string): ScriptRunRecord {
  return {
    run_id: runId,
    workspace: "/proj/a",
    workdir: "/proj/a",
    script,
    status: "running",
    exit_code: null,
    started_at: 0,
    lines: [{ id: 1, stream: "stdout", text: `log-${runId}` }],
    partial_line: "",
  };
}

function terminal(terminalId: string): TerminalRecord {
  return {
    terminal_id: terminalId,
    workspace: "/proj/a",
    cwd: "/proj/a",
    title: "终端 1",
    chunks: [],
    outputLength: 0,
    outputVersion: 0,
    trimmedChunks: 0,
    status: "running",
    exit_code: null,
  };
}

function render(props: Partial<Parameters<typeof ScriptRunnerConsole>[0]> = {}) {
  const handlers = {
    onSelectRun: vi.fn(),
    onStopRun: vi.fn(),
    onRestartRun: vi.fn(),
    onClearLogs: vi.fn(),
    onCloseRunTab: vi.fn(),
  };
  const element = (
    <ScriptRunnerConsole
      runs={[]}
      activeRunId={null}
      workspace="/proj/a"
      {...handlers}
      {...props}
    />
  );
  return { handlers, mount: () => act(async () => root.render(element)) };
}

function dblclick(element: Element) {
  element.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
}

describe("ScriptRunnerConsole", () => {
  it("只渲染传入的当前工作区运行实例，并在空状态提示", async () => {
    const { mount } = render({ runs: [run("run-a")] });
    await mount();
    expect(host.querySelectorAll("[data-run-id]")).toHaveLength(1);
    expect(host.textContent).toContain("log-run-a");
    expect(host.textContent).not.toContain("项目脚本运行控制台");

    const empty = render({ runs: [] });
    await empty.mount();
    expect(host.querySelectorAll("[data-run-id]")).toHaveLength(0);
    expect(host.textContent).toContain("项目脚本运行控制台");
  });

  it("停止进程只触发对应 run 的停止回调", async () => {
    const { handlers, mount } = render({
      runs: [run("run-a"), run("run-b")],
      activeRunId: "run-a",
    });
    await mount();
    const stop = host.querySelector<HTMLButtonElement>('button[aria-label="停止进程"]');
    expect(stop).not.toBeNull();
    await act(async () => stop!.click());
    expect(handlers.onStopRun).toHaveBeenCalledExactlyOnceWith("run-a");
  });

  it("终端标签与脚本标签分离，关闭终端不停止脚本", async () => {
    const first = render({
      runs: [run("run-a")],
      terminals: [terminal("terminal-1")],
      activeTerminalId: "terminal-1",
    });
    await first.mount();
    expect(host.querySelector("[data-terminal-id='terminal-1']")).not.toBeNull();
    expect(host.querySelector("[data-run-id='run-a']")).not.toBeNull();
    expect(host.querySelector('button[aria-label="停止进程"]')).toBeNull();

    const closeTerminal = vi.fn();
    const second = render({
      runs: [run("run-a")],
      terminals: [terminal("terminal-1")],
      activeTerminalId: "terminal-1",
      onCloseTerminal: closeTerminal,
    });
    await second.mount();
    const close = host.querySelector<HTMLButtonElement>("[data-terminal-id='terminal-1'] button");
    expect(close).not.toBeNull();
    await act(async () => close!.click());
    expect(closeTerminal).toHaveBeenCalledExactlyOnceWith("terminal-1");
    expect(first.handlers.onStopRun).not.toHaveBeenCalled();
  });
});

describe("运行实例 Tab 栏双击空白创建终端", () => {
  it("空的 Tab 栏双击空白调用 onOpenTerminal 一次", async () => {
    const onOpenTerminal = vi.fn();
    const { mount } = render({ onOpenTerminal });
    await mount();
    const tabBar = host.querySelector("[data-run-tabs]");
    expect(tabBar).not.toBeNull();
    expect(host.querySelectorAll("[data-run-id]")).toHaveLength(0);
    expect(host.querySelectorAll("[data-terminal-id]")).toHaveLength(0);

    await act(async () => {
      dblclick(tabBar!);
    });

    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it("已有标签时双击空白同样只触发一次，并阻止事件继续冒泡", async () => {
    const onOpenTerminal = vi.fn();
    const { mount } = render({
      runs: [run("run-a")],
      terminals: [terminal("terminal-1")],
      onOpenTerminal,
    });
    await mount();
    const outer = vi.fn();
    document.addEventListener("dblclick", outer);
    try {
      await act(async () => {
        dblclick(host.querySelector("[data-run-tabs]")!);
      });
    } finally {
      document.removeEventListener("dblclick", outer);
    }

    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("双击运行标签、标签文字、关闭按钮、终端标签或 + 按钮都不会创建终端", async () => {
    const onOpenTerminal = vi.fn();
    const { mount } = render({
      runs: [run("run-a")],
      terminals: [terminal("terminal-1")],
      onOpenTerminal,
    });
    await mount();
    const targets = [
      host.querySelector("[data-run-id='run-a']"),
      host.querySelector("[data-run-id='run-a'] span"),
      host.querySelector("[data-run-id='run-a'] button"),
      host.querySelector("[data-terminal-id='terminal-1']"),
      host.querySelector("[data-terminal-id='terminal-1'] button"),
      host.querySelector('button[title="新建内置终端"]'),
    ];
    for (const target of targets) {
      expect(target).not.toBeNull();
      await act(async () => {
        dblclick(target!);
      });
    }

    expect(onOpenTerminal).not.toHaveBeenCalled();
  });

  it("关闭回调允许异步且 rejection 被吞掉，不会产生未处理异常", async () => {
    const onCloseRunTab = vi.fn(async () => {
      throw new Error("stop failed");
    });
    const onCloseTerminal = vi.fn(async () => {
      throw new Error("close failed");
    });
    const { mount } = render({
      runs: [run("run-a")],
      terminals: [terminal("terminal-1")],
      onCloseRunTab,
      onCloseTerminal,
    });
    await mount();

    const runClose = host.querySelector<HTMLButtonElement>("[data-run-id='run-a'] button");
    const terminalClose = host.querySelector<HTMLButtonElement>("[data-terminal-id='terminal-1'] button");
    expect(runClose).not.toBeNull();
    expect(terminalClose).not.toBeNull();

    await act(async () => {
      runClose!.click();
      terminalClose!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onCloseRunTab).toHaveBeenCalledExactlyOnceWith("run-a");
    expect(onCloseTerminal).toHaveBeenCalledExactlyOnceWith("terminal-1");
  });
});
