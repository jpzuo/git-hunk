// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScriptsPanel } from "../ScriptsPanel";
import type { ScriptGroup, ScriptItem, ScriptRunRecord } from "../../types";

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

/** 两个工作区共用的同一个脚本：id 完全相同，只有所属工作区不同。 */
const devScript: ScriptItem = {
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

const groups: ScriptGroup[] = [
  {
    key: "node:package.json",
    ecosystem: "node",
    source_label: "package.json",
    source_file: "package.json",
    cwd: ".",
    scripts: [devScript],
  },
];

function run(runId: string, workspace: string): ScriptRunRecord {
  return {
    run_id: runId,
    workspace,
    workdir: workspace,
    script: devScript,
    status: "running",
    exit_code: null,
    started_at: 0,
    lines: [],
    partial_line: "",
  };
}

function render(props: Partial<Parameters<typeof ScriptsPanel>[0]> = {}) {
  const handlers = {
    onRefresh: vi.fn(),
    onRunScript: vi.fn(),
    onStopRun: vi.fn(),
    onRestartScript: vi.fn(),
    onSelectRun: vi.fn(),
    onOpenConfigFile: vi.fn(),
    onOpenExternalTerminal: vi.fn(),
  };
  const element = (
    <ScriptsPanel
      workdir="/proj/a"
      groups={groups}
      loading={false}
      runs={[]}
      activeRunId={null}
      {...handlers}
      {...props}
    />
  );
  return { handlers, render: () => act(async () => root.render(element)) };
}

const stopButtons = () =>
  [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="停止运行"]')];

describe("脚本运行实例按工作区隔离", () => {
  it("只有当前工作区的运行实例才显示为运行中", async () => {
    const { render: mount } = render({
      runs: [run("run-a", "/proj/a"), run("run-b", "/proj/b")],
    });
    await mount();
    // 两个工作区共用同一个 script id，但面板里当前工作区只有一个 dev 条目，
    // 因此只能出现一个「停止运行」。
    expect(stopButtons()).toHaveLength(1);
  });

  it("停止按钮只会作用到当前工作区的 run id", async () => {
    const { handlers, render: mount } = render({
      runs: [run("run-a", "/proj/a"), run("run-b", "/proj/b")],
    });
    await mount();
    await act(async () => {
      stopButtons()[0].click();
    });
    expect(handlers.onStopRun).toHaveBeenCalledExactlyOnceWith("run-a");
  });

  it("其它工作区在跑时不把本工作区显示为运行中", async () => {
    const { render: mount } = render({
      runs: [run("run-b", "/proj/b")],
    });
    await mount();
    // 当前工作区没有运行实例：应显示「运行」而不是「停止运行」。
    expect(stopButtons()).toHaveLength(0);
    expect(host.querySelector('button[aria-label^="运行"]')).not.toBeNull();
  });

  it("路径写法不同但等价时仍视为同一工作区", async () => {
    const { handlers, render: mount } = render({
      runs: [run("run-a", "C:\\Proj\\A\\")],
      workdir: "c:/proj/a",
    });
    await mount();
    const buttons = stopButtons();
    expect(buttons).toHaveLength(1);
    await act(async () => {
      buttons[0].click();
    });
    expect(handlers.onStopRun).toHaveBeenCalledExactlyOnceWith("run-a");
  });
});
