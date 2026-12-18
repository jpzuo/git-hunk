// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteWorkflowDialog } from "../RemoteWorkflowDialog";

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

function makeClient() {
  return {
    isCurrent: () => true,
    captureNavigation: () => () => true,
    remoteOptions: vi.fn(async () => ({
      local: { repository_id: "r", reference: "refs/heads/main", oid: "a".repeat(40) },
      remotes: [{ name: "origin", fetch_url: "/origin.git", push_urls: ["/origin.git"] }],
      pull_remote: "origin",
      pull_branch: "main",
      push_remote: "origin",
      push_branch: "main",
      has_upstream: true,
    })),
    branches: vi.fn(async () => []),
    preparePull: vi.fn(async () => ({
      remote: "origin", branch: "main", endpoint: "/origin.git", strategy: "merge" as const,
      merge: {
        repository_id: "r", target_ref: "refs/heads/main", target_oid: "a".repeat(40),
        source_ref: "refs/remotes/origin/main", source_oid: "b".repeat(40),
        mode: "normal" as const, relation: "fast_forward" as const, incoming_count: 1,
      },
      outgoing_count: 0, rebase_has_merges: false,
    })),
    applyPull: vi.fn(async () => ({
      outcome: "fast_forwarded" as const, before_oid: "a".repeat(40), after_oid: "b".repeat(40),
      conflict_count: 0, stdout: "", error: null,
    })),
    preparePush: vi.fn(async () => ({
      local: { repository_id: "r", reference: "refs/heads/main", oid: "b".repeat(40) },
      remote: "origin", branch: "main", endpoint: "/origin.git", mode: "normal" as const,
      set_upstream: false, remote_oid: "a".repeat(40), ahead: 1, behind: 0,
    })),
    applyPush: vi.fn(async () => ({ outcome: "pushed" as const, stdout: "Pushed", error: null, local_error: null })),
    cancelOperation: vi.fn(async () => {}),
    checkPush: vi.fn(async () => ({ outcome: "pushed" as const, stdout: "", error: null, local_error: null })),
  };
}

describe("sync workflow", () => {
  it("continues to push automatically after a successful pull when the target is unchanged", async () => {
    const client = makeClient();
    const onClose = vi.fn();
    await act(async () => {
      root.render(<RemoteWorkflowDialog
        embedded
        action="sync"
        workspace="/repo"
        targetBranch="main"
        client={client as never}
        activeWorkspace="/repo"
        onClose={onClose}
        onUpdated={() => {}}
        onResolve={() => {}}
        onShowChanges={() => {}}
        onOpenOrigin={async () => {}}
      />);
    });
    await flush(8);
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit).not.toBeNull();
    await act(async () => submit.click());
    await flush(20);

    expect(client.preparePull).toHaveBeenCalledOnce();
    expect(client.applyPull).toHaveBeenCalledOnce();
    expect(client.preparePush).toHaveBeenCalledOnce();
    expect(client.applyPush).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("远端推送已成功");
    expect(host.textContent).not.toContain("继续推送");
  });
});
