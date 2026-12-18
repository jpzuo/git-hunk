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
