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

const scriptRow = () =>
  host.querySelector<HTMLElement>('[data-script-id="node:.:package.json:dev"]');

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

describe("预设脚本只有点击播放图标才运行", () => {
  it("未运行时点击整行不会运行、不会选择，也不会重启", async () => {
    const { handlers, render: mount } = render();
    await mount();
    const row = scriptRow();
    expect(row).not.toBeNull();
    expect(row?.getAttribute("data-running")).toBe("false");

    await act(async () => {
      row!.click();
    });

    expect(handlers.onRunScript).not.toHaveBeenCalled();
    expect(handlers.onSelectRun).not.toHaveBeenCalled();
    expect(handlers.onRestartScript).not.toHaveBeenCalled();
  });

  it("点击播放图标运行一次对应脚本，且不会触发行选择", async () => {
    const { handlers, render: mount } = render();
    await mount();
    const play = host.querySelector<HTMLButtonElement>('button[aria-label^="运行"]');
    expect(play).not.toBeNull();

    await act(async () => {
      play!.click();
    });

    expect(handlers.onRunScript).toHaveBeenCalledExactlyOnceWith(devScript);
    expect(handlers.onSelectRun).not.toHaveBeenCalled();
    expect(handlers.onRestartScript).not.toHaveBeenCalled();
  });

  it("运行中点击整行只选择对应运行实例，不重新运行也不重启", async () => {
    const { handlers, render: mount } = render({
      runs: [run("run-a", "/proj/a")],
      activeRunId: "run-a",
    });
    await mount();
    const row = scriptRow();
    expect(row?.getAttribute("data-running")).toBe("true");

    await act(async () => {
      row!.click();
    });

    expect(handlers.onSelectRun).toHaveBeenCalledExactlyOnceWith("run-a");
    expect(handlers.onRunScript).not.toHaveBeenCalled();
    expect(handlers.onRestartScript).not.toHaveBeenCalled();
  });

  it("运行中的停止、重启、外部终端图标各自生效且不触发行选择", async () => {
    const { handlers, render: mount } = render({
      runs: [run("run-a", "/proj/a")],
      activeRunId: "run-a",
    });
    await mount();

    const clickIcon = async (label: string) => {
      const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(button).not.toBeNull();
      await act(async () => {
        button!.click();
      });
    };

    await clickIcon("重启脚本");
    await clickIcon("停止运行");
    await clickIcon("在外部终端打开所在目录");

    expect(handlers.onRestartScript).toHaveBeenCalledExactlyOnceWith(devScript, "run-a");
    expect(handlers.onStopRun).toHaveBeenCalledExactlyOnceWith("run-a");
    expect(handlers.onOpenExternalTerminal).toHaveBeenCalledExactlyOnceWith(".");
    expect(handlers.onSelectRun).not.toHaveBeenCalled();
    expect(handlers.onRunScript).not.toHaveBeenCalled();
  });

  it("其它工作区在跑时，本工作区的行点击也不会误运行或误选择", async () => {
    const { handlers, render: mount } = render({
      runs: [run("run-b", "/proj/b")],
    });
    await mount();

    await act(async () => {
      scriptRow()!.click();
    });

    expect(handlers.onRunScript).not.toHaveBeenCalled();
    expect(handlers.onSelectRun).not.toHaveBeenCalled();
  });
});
