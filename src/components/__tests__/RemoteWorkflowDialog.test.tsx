// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteWorkflowDialog } from "../RemoteWorkflowDialog";
import type { RemoteOptions } from "../../types";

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

const flush = async (rounds = 6) => {
  for (let index = 0; index < rounds; index++) {
    await act(async () => { await Promise.resolve(); });
  }
};

const MAIN_OPTIONS: RemoteOptions = {
  local: { repository_id: "r", reference: "refs/heads/main", oid: "a".repeat(40) },
  remotes: [{ name: "origin", fetch_url: "/origin.git", push_urls: ["/origin.git"] }],
  pull_remote: "origin",
  pull_branch: "main",
  push_remote: "origin",
  push_branch: "main",
  has_upstream: true,
};

/** 上游存在但名称与本地分支不同：Git 无法解析 push ref，push_branch 为 null。 */
const MISMATCH_OPTIONS: RemoteOptions = {
  local: { repository_id: "r", reference: "refs/heads/feature/new", oid: "a".repeat(40) },
  remotes: [{ name: "origin", fetch_url: "/origin.git", push_urls: ["/origin.git"] }],
  pull_remote: "origin",
  pull_branch: "feature/old",
  push_remote: "origin",
  push_branch: null,
  has_upstream: true,
};

function makeClient(options: RemoteOptions = MAIN_OPTIONS) {
  const targetBranch = options.local.reference.replace(/^refs\/heads\//, "");
  return {
    isCurrent: () => true,
    captureNavigation: () => () => true,
    remoteOptions: vi.fn(async () => options),
    branches: vi.fn(async () => []),
    preparePull: vi.fn(async (remote: string, branch: string, strategy: "merge" | "rebase" | "ff_only") => ({
      remote, branch, endpoint: "/origin.git", strategy,
      merge: {
        repository_id: "r", target_ref: `refs/heads/${targetBranch}`, target_oid: "a".repeat(40),
        source_ref: `refs/remotes/${remote}/${branch}`, source_oid: "b".repeat(40),
        mode: "normal" as const, relation: "fast_forward" as const, incoming_count: 1,
      },
      outgoing_count: 0, rebase_has_merges: false,
    })),
    applyPull: vi.fn(async () => ({
      outcome: "fast_forwarded" as const, before_oid: "a".repeat(40), after_oid: "b".repeat(40),
      conflict_count: 0, stdout: "", error: null,
    })),
    preparePush: vi.fn(async (remote: string, branch: string, mode: "normal" | "force", setUpstream: boolean) => ({
      local: { repository_id: "r", reference: `refs/heads/${targetBranch}`, oid: "b".repeat(40) },
      remote, branch, endpoint: "/origin.git", mode,
      set_upstream: setUpstream, remote_oid: "a".repeat(40), ahead: 1, behind: 0,
    })),
    applyPush: vi.fn(async () => ({ outcome: "pushed" as const, stdout: "Pushed", error: null, local_error: null })),
    cancelOperation: vi.fn(async () => {}),
    checkPush: vi.fn(async () => ({ outcome: "pushed" as const, stdout: "", error: null, local_error: null })),
  };
}

function checkboxFor(text: string): HTMLInputElement {
  const label = [...host.querySelectorAll("label")].find((item) => item.textContent?.includes(text));
  const input = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error(`找不到复选框：${text}`);
  return input;
}

async function renderDialog(client: ReturnType<typeof makeClient>, action: "push" | "sync", targetBranch: string) {
  const onClose = vi.fn();
  const onUpdated = vi.fn();
  await act(async () => {
    root.render(<RemoteWorkflowDialog
      embedded
      action={action}
      workspace="/repo"
      targetBranch={targetBranch}
      client={client as never}
      activeWorkspace="/repo"
      onClose={onClose}
      onUpdated={onUpdated}
      onResolve={() => {}}
      onShowChanges={() => {}}
      onOpenOrigin={async () => {}}
    />);
  });
  await flush(8);
  return { onClose, onUpdated };
}

describe("push workflow", () => {
  it("warns when the upstream uses another name and leaves the target unset", async () => {
    const client = makeClient(MISMATCH_OPTIONS);
    await renderDialog(client, "push", "feature/new");

    expect(host.textContent).toContain(
      "当前分支的上游指向其他名称的分支；请选择目标分支，必要时勾选「推送成功后设置上游」。",
    );
    const targetInput = host.querySelector<HTMLInputElement>('input[aria-label="目标分支"]');
    expect(targetInput).not.toBeNull();
    expect(targetInput!.value).toBe("");
    expect(checkboxFor("推送成功后设置上游").checked).toBe(false);
    expect(checkboxFor("新建远端分支").checked).toBe(false);
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(client.preparePush).not.toHaveBeenCalled();
    expect(client.applyPush).not.toHaveBeenCalled();
  });

  it("pre-fills the resolved target without the mismatch warning", async () => {
    const client = makeClient();
    await renderDialog(client, "push", "main");

    expect(host.textContent).not.toContain("当前分支的上游指向其他名称的分支");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="目标分支"]')!.value).toBe("main");
    expect(checkboxFor("推送成功后设置上游").checked).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });
});

describe("sync workflow", () => {
  it("continues to push automatically after a successful pull when the target is unchanged", async () => {
    const client = makeClient();
    const { onClose } = await renderDialog(client, "sync", "main");
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit).not.toBeNull();
    await act(async () => submit.click());
    await flush(20);

    expect(client.preparePull).toHaveBeenCalledExactlyOnceWith("origin", "main", "merge");
    expect(client.applyPull).toHaveBeenCalledOnce();
    expect(client.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "main", "normal", false);
    expect(client.applyPush).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("远端推送已成功");
    expect(host.textContent).not.toContain("继续推送");
  });

  it("falls back to the target branch and sets upstream after sync when push_branch is missing", async () => {
    const client = makeClient(MISMATCH_OPTIONS);
    const { onClose } = await renderDialog(client, "sync", "feature/new");

    expect(host.querySelector<HTMLInputElement>('input[aria-label="来源分支"]')!.value).toBe("feature/old");
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit).not.toBeNull();
    await act(async () => submit.click());
    await flush(20);

    expect(client.remoteOptions).toHaveBeenCalledTimes(2);
    expect(client.preparePull).toHaveBeenCalledExactlyOnceWith("origin", "feature/old", "merge");
    expect(client.applyPull).toHaveBeenCalledOnce();
    expect(client.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "feature/new", "normal", true);
    expect(client.applyPush).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("远端推送已成功");
    expect(host.textContent).toContain("feature/new → origin/feature/new");
  });
});
