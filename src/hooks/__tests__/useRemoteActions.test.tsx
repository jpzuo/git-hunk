// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useRemoteActions,
  readSyncStrategy,
  writeSyncStrategy,
  REMOTE_SLOW_HINT_MS,
  type RemoteActionApi,
} from "../useRemoteActions";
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
    cancelOperationForWorkspace: vi.fn(async () => {}),
    fetch: vi.fn(async (): Promise<SyncResult> => syncOk),
  };
}

function makeNotify() {
  const calls: { kind: string; text: string; progress?: boolean; actions?: { label: string }[] }[] = [];
  const handles: { id: string; update: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  const notify = vi.fn((input: { kind: string; text: string; progress?: boolean; actions?: { label: string }[] }) => {
    calls.push(input);
    const handle = { id: `n${calls.length}`, update: vi.fn(), close: vi.fn() };
    handles.push(handle);
    return handle;
  });
  return { notify, calls, handles };
}

async function mount(api: ReturnType<typeof makeApi>, overrides: Record<string, unknown> = {}) {
  const { notify, calls, handles } = makeNotify();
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
  return { actions: actions as unknown as RemoteActionApi, notify, calls, handles, refresh, reloadHistory };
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

  it("closes the progress notice and releases the guard after a failure", async () => {
    const api = makeApi();
    api.sync.mockRejectedValueOnce(new Error("同步失败"));
    const { actions, handles } = await mount(api);
    await act(async () => {
      await actions.sync();
    });
    expect(handles[0].close).toHaveBeenCalledOnce();
    await act(async () => {
      await actions.sync();
    });
    expect(api.sync).toHaveBeenCalledTimes(2);
    expect(handles[handles.length - 1].update).toHaveBeenCalledWith(
      expect.objectContaining({ progress: false }),
    );
  });

  it("tracks in-flight actions per workspace instead of blocking after a switch", async () => {
    const api = makeApi();
    const { notify } = makeNotify();
    let release!: (result: SyncResult) => void;
    api.sync.mockImplementationOnce(
      () => new Promise<SyncResult>((resolve) => { release = resolve; }),
    );
    let currentStatus = status;
    let actions!: RemoteActionApi;
    function Harness() {
      actions = useRemoteActions({
        api: api as never,
        status: currentStatus,
        notify: notify as never,
        refresh: vi.fn(async () => {}),
        reloadHistory: vi.fn(async () => {}),
      });
      return null;
    }
    await act(async () => root.render(<Harness />));
    let first!: Promise<void>;
    await act(async () => { first = actions.sync(); });
    expect(actions.isBusy("/repo")).toBe(true);
    expect(actions.isBusy("/other")).toBe(false);
    currentStatus = { ...status, workdir: "/other" };
    await act(async () => root.render(<Harness />));
    await act(async () => {
      await actions.sync();
    });
    expect(api.sync).toHaveBeenCalledTimes(2);
    expect(actions.isBusy("/repo")).toBe(true);
    expect(actions.isBusy("/other")).toBe(false);
    await act(async () => {
      release(syncOk);
      await first;
    });
    expect(actions.isBusy("/repo")).toBe(false);
    expect(actions.isBusy("/other")).toBe(false);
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

  it("reports a preflight failure and releases the guard for another attempt", async () => {
    const api = makeApi();
    api.remoteOptions.mockRejectedValueOnce(new Error("无法读取远端选项"));
    const { actions, calls } = await mount(api);
    await act(async () => {
      await actions.pull("merge");
    });
    const failure = calls.find((call) => call.kind === "error")!;
    expect(failure.text).toContain("拉取失败");
    expect(failure.text).toContain("无法读取远端选项");
    expect(api.preparePull).not.toHaveBeenCalled();
    await act(async () => {
      await actions.pull("merge");
    });
    expect(api.preparePull).toHaveBeenCalledOnce();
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
    const { actions, refresh, reloadHistory } = await mount(api);
    await act(async () => {
      await actions.push();
    });
    expect(api.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "main", "normal", false);
    expect(api.applyPush).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(reloadHistory).toHaveBeenCalledOnce();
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
    const { actions } = await mount(api, { confirm });
    await act(async () => {
      await actions.pushForce();
    });
    expect(api.preparePush).toHaveBeenCalledExactlyOnceWith("origin", "main", "force", false);
    expect(confirm).toHaveBeenCalledOnce();
    expect((confirm.mock.calls[0] as unknown[])[0]).toMatchObject({ title: "强制推送？" });
    expect(api.applyPush).toHaveBeenCalledOnce();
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

describe("workspace busy state", () => {
  it("keeps concurrent workspaces independent while both are in flight", async () => {
    const api = makeApi();
    let releaseFirst!: (result: SyncResult) => void;
    let releaseSecond!: (result: SyncResult) => void;
    api.sync
      .mockImplementationOnce(
        () => new Promise<SyncResult>((resolve) => { releaseFirst = resolve; }),
      )
      .mockImplementationOnce(
        () => new Promise<SyncResult>((resolve) => { releaseSecond = resolve; }),
      );
    const { notify } = makeNotify();
    let currentStatus = status;
    let actions!: RemoteActionApi;
    function Harness() {
      actions = useRemoteActions({
        api: api as never,
        status: currentStatus,
        notify: notify as never,
        refresh: vi.fn(async () => {}),
        reloadHistory: vi.fn(async () => {}),
      });
      return null;
    }
    await act(async () => root.render(<Harness />));
    let first!: Promise<void>;
    await act(async () => { first = actions.sync(); });
    expect(actions.isBusy("/repo")).toBe(true);
    expect(actions.isBusy("/other")).toBe(false);

    currentStatus = { ...status, workdir: "/other" };
    await act(async () => root.render(<Harness />));
    let second!: Promise<void>;
    await act(async () => { second = actions.sync(); });
    expect(actions.isBusy("/repo")).toBe(true);
    expect(actions.isBusy("/other")).toBe(true);

    await act(async () => {
      releaseSecond(syncOk);
      await second;
    });
    expect(actions.isBusy("/repo")).toBe(true);
    expect(actions.isBusy("/other")).toBe(false);

    await act(async () => {
      releaseFirst(syncOk);
      await first;
    });
    expect(actions.isBusy("/repo")).toBe(false);
  });

  it("normalizes workspace paths when querying busy state", async () => {
    const api = makeApi();
    let release!: (result: SyncResult) => void;
    api.sync.mockImplementationOnce(
      () => new Promise<SyncResult>((resolve) => { release = resolve; }),
    );
    const { notify } = makeNotify();
    let actions!: RemoteActionApi;
    function Harness() {
      actions = useRemoteActions({
        api: api as never,
        status: { ...status, workdir: "C:\\Repo\\" },
        notify: notify as never,
        refresh: vi.fn(async () => {}),
        reloadHistory: vi.fn(async () => {}),
      });
      return null;
    }
    await act(async () => root.render(<Harness />));
    let pending!: Promise<void>;
    await act(async () => { pending = actions.sync(); });
    expect(actions.isBusy("c:/repo")).toBe(true);
    expect(actions.isBusy("C:\\Other\\")).toBe(false);
    await act(async () => {
      release(syncOk);
      await pending;
    });
    expect(actions.isBusy("c:/repo")).toBe(false);
  });

  it("releases busy after a failure and leaves it unchanged when a duplicate is rejected", async () => {
    const api = makeApi();
    let rejectFirst!: (error: Error) => void;
    api.sync.mockImplementationOnce(
      () => new Promise<SyncResult>((_, reject) => { rejectFirst = reject; }),
    );
    const { actions, notify } = await mount(api);
    let first!: Promise<void>;
    await act(async () => { first = actions.sync(); });
    await act(async () => {
      await actions.sync();
    });
    expect(api.sync).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: "error",
      text: expect.stringContaining("正在进行"),
    }));
    expect(actions.isBusy("/repo")).toBe(true);

    await act(async () => {
      rejectFirst(new Error("网络不可达"));
      await first;
    });
    expect(actions.isBusy("/repo")).toBe(false);
    await act(async () => {
      await actions.sync();
    });
    expect(api.sync).toHaveBeenCalledTimes(2);
    expect(actions.isBusy("/repo")).toBe(false);
  });
});

describe("post-action refresh", () => {
  it("clears busy before status and history refresh finish", async () => {
    const api = makeApi();
    let releaseRefresh!: () => void;
    const refresh = vi.fn(
      () => new Promise<void>((resolve) => { releaseRefresh = resolve; }),
    );
    const reloadHistory = vi.fn(async () => {});
    const { actions } = await mount(api, { refresh, reloadHistory });
    await act(async () => {
      await actions.sync();
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(reloadHistory).not.toHaveBeenCalled();
    expect(actions.isBusy("/repo")).toBe(false);
    await act(async () => {
      releaseRefresh();
      await Promise.resolve();
    });
    expect(reloadHistory).toHaveBeenCalledOnce();
  });

  it("reports a refresh failure separately without marking the action as failed", async () => {
    const api = makeApi();
    const refresh = vi.fn(async () => {
      throw new Error("status unavailable");
    });
    const { actions, calls, handles } = await mount(api, { refresh });
    await act(async () => {
      await actions.sync();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const errors = calls.filter((call) => call.kind === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0].text).toContain("刷新仓库状态失败");
    expect(errors[0].text).not.toContain("同步失败");
    expect(handles[0].update).toHaveBeenCalledWith(expect.objectContaining({
      progress: false,
      text: expect.stringContaining("已同步"),
    }));
    expect(actions.isBusy("/repo")).toBe(false);
  });
});

describe("slow network feedback", () => {
  it("offers cancel while waiting and shows a hint after the threshold", async () => {
    const api = makeApi();
    let rejectSync!: (error: Error) => void;
    api.sync.mockImplementationOnce(
      () => new Promise<SyncResult>((_, reject) => { rejectSync = reject; }),
    );
    const { actions, handles } = await mount(api);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let pending!: Promise<void>;
      await act(async () => { pending = actions.sync(); });
      expect(handles).toHaveLength(1);
      type UpdatePatch = {
        text?: string;
        actions?: { label: string; run: () => void | Promise<void> }[];
      };
      const updates = () =>
        handles[0].update.mock.calls.map((call) => (call as unknown[])[0] as UpdatePatch);
      const cancel = updates()[0]?.actions?.find((action) => action.label === "取消");
      expect(cancel).toBeDefined();
      expect(updates().some((patch) => patch.text?.includes("网络较慢"))).toBe(false);

      await act(async () => {
        vi.advanceTimersByTime(REMOTE_SLOW_HINT_MS);
      });
      expect(updates().some((patch) => patch.text?.includes("网络较慢"))).toBe(true);

      await act(async () => {
        await cancel!.run();
      });
      expect(api.cancelOperationForWorkspace).toHaveBeenCalledExactlyOnceWith("/repo");

      await act(async () => {
        rejectSync(new Error("Git 操作已取消；请检查当前仓库状态，已完成的步骤会保留"));
        await pending;
      });
      expect(actions.isBusy("/repo")).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the cancel action and hint timer on success", async () => {
    const api = makeApi();
    const { actions, handles } = await mount(api);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        await actions.sync();
      });
      const updates = handles[0].update.mock.calls.map(
        (call) => (call as unknown[])[0] as { progress?: boolean; actions?: unknown[] },
      );
      expect(updates.some((patch) => patch.progress === false && patch.actions?.length === 0)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => {
        vi.advanceTimersByTime(REMOTE_SLOW_HINT_MS);
      });
      expect(handles[0].update.mock.calls.some(
        (call) => ((call as unknown[])[0] as { text?: string }).text?.includes("网络较慢"),
      )).toBe(false);
    } finally {
      vi.useRealTimers();
    }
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
