// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRemoteActions, readSyncStrategy, writeSyncStrategy, type RemoteActionApi } from "../useRemoteActions";
import type {
  MergeResult,
  PullPlan,
  PushPlan,
  PushResult,
  RemoteOptions,
  RepoStatus,
  SyncResult,
} from "../../types";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const status: RepoStatus = {
  workdir: "/repo",
  branch: "main",
  upstream: "origin/main",
  has_head: true,
  detached: false,
  operation: null,
  ahead: 0,
  behind: 0,
  staged: [],
  unstaged: [],
  untracked: [],
};

const syncOk: SyncResult = { success: true, stdout: "", stderr: "" };
const upstreamless = (): RemoteOptions => ({
  local: { repository_id: "r", reference: "refs/heads/main", oid: "a" },
  remotes: [{ name: "origin", fetch_url: "f", push_urls: ["p"] }],
  pull_remote: null,
  pull_branch: null,
  push_remote: "origin",
  push_branch: null,
  has_upstream: false,
});

/** 上游存在但名称与本地分支不同：Git 无法解析 push ref，push_branch 为 null。 */
const upstreamMismatch = (): RemoteOptions => ({
  local: { repository_id: "r", reference: "refs/heads/feature/new", oid: "a" },
  remotes: [{ name: "origin", fetch_url: "f", push_urls: ["p"] }],
  pull_remote: "origin",
  pull_branch: "feature/old",
  push_remote: "origin",
  push_branch: null,
  has_upstream: true,
});

function makeApi() {
  return {
    isCurrent: vi.fn(() => true),
    status: vi.fn(async (): Promise<RepoStatus> => status),
    sync: vi.fn(async (): Promise<SyncResult> => syncOk),
    remoteOptions: vi.fn(
      async (): Promise<RemoteOptions> => ({
        local: { repository_id: "r", reference: "refs/heads/main", oid: "a" },
        remotes: [{ name: "origin", fetch_url: "f", push_urls: ["p"] }],
        pull_remote: "origin",
        pull_branch: "main",
        push_remote: "origin",
        push_branch: "main",
        has_upstream: true,
      }),
    ),
    remotes: vi.fn(async () => [{ name: "origin", url: "f", push_url: null }]),
    preparePull: vi.fn(
      async (remote: string, branch: string, strategy: string): Promise<PullPlan> => ({
        remote,
        branch,
        endpoint: "p",
        strategy: strategy as PullPlan["strategy"],
        merge: {
          repository_id: "r",
          target_ref: "refs/heads/main",
          target_oid: "a",
          source_ref: "refs/remotes/origin/main",
          source_oid: "b",
          mode: "normal",
          relation: "fast_forward",
          incoming_count: 1,
        },
        outgoing_count: 0,
        rebase_has_merges: false,
      }),
    ),
    applyPull: vi.fn(
      async (): Promise<MergeResult> => ({
        outcome: "fast_forwarded",
        before_oid: "a",
        after_oid: "b",
        conflict_count: 0,
        stdout: "",
        error: null,
      }),
    ),
    preparePush: vi.fn(
      async (
        remote: string,
        branch: string,
        mode: "normal" | "force",
        set_upstream: boolean,
      ): Promise<PushPlan> => ({
        local: { repository_id: "r", reference: "refs/heads/main", oid: "a" },
        remote,
        branch,
        endpoint: "p",
        mode,
        set_upstream,
        remote_oid: "b",
        ahead: 1,
        behind: 0,
      }),
    ),
    applyPush: vi.fn(
      async (): Promise<PushResult> => ({
        outcome: "pushed",
        stdout: "",
        error: null,
        local_error: null,
      }),
    ),
    publishBranch: vi.fn(async (): Promise<SyncResult> => syncOk),
    abortOperation: vi.fn(async (): Promise<SyncResult> => syncOk),
    fetch: vi.fn(async (): Promise<SyncResult> => syncOk),
  };
}

interface NotifyCall {
  kind: string;
  text: string;
  progress?: boolean;
  actions?: { label: string }[];
}

interface NotifyUpdate {
  id: string;
  text?: string;
  progress?: boolean;
}

function makeNotify() {
  const calls: NotifyCall[] = [];
  // 进度通知的最终文案通过 handle.update 落地，测试需要捕获它才能断言成功提示。
  const updates: NotifyUpdate[] = [];
  const notify = vi.fn((input: NotifyCall) => {
    calls.push(input);
    const id = `n${calls.length}`;
    return {
      id,
      update: vi.fn((patch: { text?: string; progress?: boolean }) => {
        updates.push({ id, ...patch });
      }),
      close: vi.fn(),
    };
  });
  return { notify, calls, updates };
}

async function mount(api: ReturnType<typeof makeApi>, overrides: Record<string, unknown> = {}) {
  const { notify, calls, updates } = makeNotify();
  const refresh = vi.fn(async () => {});
  const reloadHistory = vi.fn(async () => {});
  let actions: RemoteActionApi | null = null;
  function Harness() {
    actions = useRemoteActions({
      api: api as never,
      status,
      notify: notify as never,
      refresh,
      reloadHistory,
      ...overrides,
    });
    return null;
  }
  await act(async () => root.render(<Harness />));
  return { actions: actions as unknown as RemoteActionApi, notify, calls, updates, refresh, reloadHistory };
}

describe("sync", () => {
  it("runs one IPC call with the stored strategy and no dialog", async () => {
    const api = makeApi();
    writeSyncStrategy("rebase");
    const { actions, calls } = await mount(api);
    await act(async () => {
      await actions.sync();
    });
    expect(api.sync).toHaveBeenCalledExactlyOnceWith("rebase");
    expect(api.remoteOptions).not.toHaveBeenCalled();
    expect(api.remotes).not.toHaveBeenCalled();
    expect(calls.some((call) => call.progress)).toBe(true);
    expect(calls[calls.length - 1].kind).toBe("info");
  });

  it("defaults to a merge strategy when nothing is stored", async () => {
    const api = makeApi();
    const { actions } = await mount(api);
    await act(async () => {
      await actions.sync();
    });
    expect(api.sync).toHaveBeenCalledExactlyOnceWith("merge");
  });

  it("keeps the fetch-stage error and offers a retry", async () => {
    const api = makeApi();
    api.sync.mockRejectedValue(new Error("同步在 fetch 阶段停止：没有远端"));
    const { actions, calls } = await mount(api);
    await act(async () => {
      await actions.sync();
    });
    const failure = calls.find((call) => call.kind === "error")!;
    expect(failure.text).toContain("fetch 阶段");
    expect(failure.actions?.map((action) => action.label)).toContain("重试");
  });

  it("stops at a conflict and never offers to push", async () => {
    const api = makeApi();
    api.status.mockResolvedValue({
      ...status,
      unstaged: [{ path: "a.ts", status: "conflicted" } as never],
    });
    api.sync.mockRejectedValue(new Error("同步在 Fetch/整合阶段停止：冲突"));
    const onResolveConflicts = vi.fn();
    const { actions, calls } = await mount(api, { onResolveConflicts });
    await act(async () => {
      await actions.sync();
    });
    const failure = calls.find((call) => call.kind === "error")!;
    expect(failure.actions?.map((action) => action.label)).toEqual(
      expect.arrayContaining(["解决冲突", "中止当前操作"]),
    );
    expect(api.applyPush).not.toHaveBeenCalled();
  });

  it("does nothing without an open repository", async () => {
    const api = makeApi();
    const { notify } = makeNotify();
    const actionsHolder = { current: null as RemoteActionApi | null };
    function Harness() {
      actionsHolder.current = useRemoteActions({
        api: api as never,
        status: null,
        notify: notify as never,
        refresh: vi.fn(async () => {}),
        reloadHistory: vi.fn(async () => {}),
      });
      return null;
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      await actionsHolder.current!.sync();
    });
    expect(api.sync).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "error", text: "请先打开 Git 仓库" }));
  });
});

describe("pull", () => {
  it("prepares and applies a pull without pushing", async () => {
    const api = makeApi();
    const { actions } = await mount(api);
    await act(async () => {
      await actions.pull("merge");
    });
    expect(api.preparePull).toHaveBeenCalledExactlyOnceWith("origin", "main", "merge");
    expect(api.applyPull).toHaveBeenCalledOnce();
    expect(api.applyPush).not.toHaveBeenCalled();
  });

  it("refuses to pull without an upstream and points at publish", async () => {
    const api = makeApi();
    api.remoteOptions.mockResolvedValue(upstreamless());
    const { actions, calls } = await mount(api);
    await act(async () => {
      await actions.pull();
    });
    expect(api.preparePull).not.toHaveBeenCalled();
    const failure = calls.find((call) => call.kind === "error")!;
    expect(failure.actions?.map((action) => action.label)).toContain("发布分支");
  });

  it("treats a paused integration as a failure instead of a success", async () => {
    const api = makeApi();
    api.applyPull.mockResolvedValue({
      outcome: "conflicted",
      before_oid: "a",
      after_oid: "a",
      conflict_count: 2,
      stdout: "",
      error: null,
    });
    const { actions, calls } = await mount(api, { onResolveConflicts: vi.fn() });
    await act(async () => {
      await actions.pull();
    });
    expect(calls.some((call) => call.kind === "error")).toBe(true);
    expect(calls.some((call) => call.text.startsWith("已拉取"))).toBe(false);
  });
});

describe("push and publish", () => {
  it("pushes the resolved target once and updates tracking", async () => {
    const api = makeApi();
    const { actions, refresh, reloadHistory, updates } = await mount(api);
    await act(async () => {
      await actions.push();
    });
    expect(api.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "main", "normal", false);
    expect(api.applyPush).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(reloadHistory).toHaveBeenCalledOnce();
    expect(updates.some((patch) => patch.text === "已推送 main → origin/main")).toBe(true);
    expect(updates.some((patch) => patch.text?.includes("已设为上游"))).toBe(false);
  });

  it("falls back to the local branch name and sets upstream when the upstream name differs", async () => {
    const api = makeApi();
    api.remoteOptions.mockResolvedValue(upstreamMismatch());
    const { actions, refresh, reloadHistory, updates } = await mount(api, {
      status: { ...status, branch: "feature/new", upstream: "origin/feature/old" },
    });
    await act(async () => {
      await actions.push();
    });
    expect(api.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "feature/new", "normal", true);
    expect(api.applyPush).toHaveBeenCalledOnce();
    expect(api.publishBranch).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
    expect(reloadHistory).toHaveBeenCalledOnce();
    expect(
      updates.some((patch) => patch.text === "已推送 feature/new → origin/feature/new（已设为上游）"),
    ).toBe(true);
  });

  it("delegates to publish when the branch has no upstream", async () => {
    const api = makeApi();
    api.remoteOptions.mockResolvedValue(upstreamless());
    const { actions } = await mount(api);
    await act(async () => {
      await actions.push();
    });
    expect(api.preparePush).not.toHaveBeenCalled();
    expect(api.publishBranch).toHaveBeenCalledExactlyOnceWith("origin");
  });

  it("publishes to the only remote without asking", async () => {
    const api = makeApi();
    const pickRemote = vi.fn(async () => "origin");
    const { actions } = await mount(api, { pickRemote });
    await act(async () => {
      await actions.publish();
    });
    expect(pickRemote).not.toHaveBeenCalled();
    expect(api.publishBranch).toHaveBeenCalledExactlyOnceWith("origin");
  });

  it("asks which remote to publish to when several exist", async () => {
    const api = makeApi();
    api.remotes.mockResolvedValue([
      { name: "origin", url: "f", push_url: null },
      { name: "upstream", url: "u", push_url: null },
    ]);
    const pickRemote = vi.fn(async () => "upstream");
    const { actions } = await mount(api, { pickRemote });
    await act(async () => {
      await actions.publish();
    });
    expect(pickRemote).toHaveBeenCalledExactlyOnceWith(["origin", "upstream"]);
    expect(api.publishBranch).toHaveBeenCalledExactlyOnceWith("upstream");
  });

  it("publishes nothing when the remote choice is cancelled", async () => {
    const api = makeApi();
    api.remotes.mockResolvedValue([
      { name: "origin", url: "f", push_url: null },
      { name: "upstream", url: "u", push_url: null },
    ]);
    const { actions } = await mount(api, { pickRemote: vi.fn(async () => null) });
    await act(async () => {
      await actions.publish();
    });
    expect(api.publishBranch).not.toHaveBeenCalled();
  });

  it("explains a missing remote and offers the catalog", async () => {
    const api = makeApi();
    api.remotes.mockResolvedValue([]);
    const onOpenCatalog = vi.fn();
    const { actions, calls } = await mount(api, { onOpenCatalog });
    await act(async () => {
      await actions.publish();
    });
    const failure = calls.find((call) => call.kind === "error")!;
    expect(failure.actions?.map((action) => action.label)).toContain("打开仓库管理");
  });

  it("retries only the normal push when a push is rejected, without escalating to sync", async () => {
    const api = makeApi();
    api.applyPush.mockResolvedValue({
      outcome: "rejected",
      stdout: "",
      error: "non-fast-forward",
      local_error: null,
    });
    const { actions, calls } = await mount(api);
    await act(async () => {
      await actions.push();
    });
    const failure = calls.find((call) => call.kind === "error")!;
    const retry = failure.actions?.find((action) => action.label === "重试");
    expect(retry).toBeDefined();
    expect(failure.actions?.map((action) => action.label)).not.toContain("拉取后重试");
    expect(api.preparePush).toHaveBeenCalledTimes(1);
    expect(api.preparePush.mock.calls[0][2]).toBe("normal");
    await act(async () => { await (retry as unknown as { run: () => Promise<void> }).run(); });
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.preparePush).toHaveBeenCalledTimes(2);
    expect(api.applyPush).toHaveBeenCalledTimes(2);
  });
});

describe("forced push", () => {
  it("shows the remote OID and only pushes after confirmation", async () => {
    const api = makeApi();
    const confirm = vi.fn(async () => true);
    const { actions, updates } = await mount(api, { confirm });
    await act(async () => {
      await actions.pushForce();
    });
    expect(api.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "main", "force", false);
    expect(confirm).toHaveBeenCalledOnce();
    expect((confirm.mock.calls[0] as unknown[])[0]).toMatchObject({ title: "强制推送？" });
    const confirmation = (confirm.mock.calls[0] as unknown[])[0] as { detail?: string };
    expect(confirmation.detail).not.toContain("推送成功后将把上游设为");
    expect(api.applyPush).toHaveBeenCalledOnce();
    expect(updates.some((patch) => patch.text?.includes("已设为上游"))).toBe(false);
  });

  it("forces the local branch name and explains the new upstream when the upstream name differs", async () => {
    const api = makeApi();
    api.remoteOptions.mockResolvedValue(upstreamMismatch());
    const confirm = vi.fn(async () => true);
    const { actions, updates } = await mount(api, {
      confirm,
      status: { ...status, branch: "feature/new", upstream: "origin/feature/old" },
    });
    await act(async () => {
      await actions.pushForce();
    });
    expect(api.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "feature/new", "force", true);
    expect(confirm).toHaveBeenCalledOnce();
    const confirmation = (confirm.mock.calls[0] as unknown[])[0] as {
      title: string;
      message: string;
      detail?: string;
    };
    expect(confirmation.title).toBe("强制推送？");
    expect(confirmation.message).toContain("origin/feature/new");
    expect(confirmation.detail).toContain("推送成功后将把上游设为 origin/feature/new");
    expect(api.applyPush).toHaveBeenCalledOnce();
    expect(
      updates.some((patch) => patch.text === "已强制推送 → origin/feature/new（已设为上游）"),
    ).toBe(true);
  });

  it("does not push when the confirmation is declined", async () => {
    const api = makeApi();
    const { actions } = await mount(api, { confirm: vi.fn(async () => false) });
    await act(async () => {
      await actions.pushForce();
    });
    expect(api.applyPush).not.toHaveBeenCalled();
  });
});

describe("fetch", () => {
  it("uses the requested scope", async () => {
    const api = makeApi();
    const { actions } = await mount(api);
    await act(async () => {
      await actions.fetch({ all: false, prune: true });
    });
    expect(api.fetch).toHaveBeenCalledExactlyOnceWith(undefined, { all: false, prune: true });
  });

  it("defaults to all remotes without pruning", async () => {
    const api = makeApi();
    const { actions } = await mount(api);
    await act(async () => {
      await actions.fetch();
    });
    expect(api.fetch).toHaveBeenCalledExactlyOnceWith(undefined, { all: true, prune: false });
  });
});

describe("strategy preference", () => {
  it("round-trips a valid strategy and ignores garbage", () => {
    expect(readSyncStrategy()).toBe("merge");
    writeSyncStrategy("ff_only");
    expect(readSyncStrategy()).toBe("ff_only");
    localStorage.setItem("git-hunk.sync.strategy", "not-a-strategy");
    expect(readSyncStrategy()).toBe("merge");
  });
});
