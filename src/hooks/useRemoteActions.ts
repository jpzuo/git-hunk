/**
 * 远端动作层：把「同步 / 拉取 / 推送 / 发布」从多步表单收敛成一次调用。
 *
 * 设计原则（对齐 VS Code 内置 Git 扩展）：
 * - 默认路径零弹窗：能推断出 remote/branch 就直接执行，进度放在通知里；
 * - 只有真正需要用户决策时才打断（多远端选择、强推确认、冲突、推被拒）；
 * - 安全语义不降级：整合仍固定远端 OID，强推仍走 force-with-lease，
 *   冲突或推被拒时绝不自作主张地继续 push、rebase 或强制覆盖。
 */

import { useCallback, useRef, useState } from "react";
import type { RepositoryApi } from "../api";
import type { PullStrategy, RemoteAction, RepoStatus } from "../types";
import { isCancelledAction } from "../utils/actionErrors";
import { recordGitOutput } from "../utils/gitOutput";
import { workspaceIdentity } from "../utils/workspaceIdentity";
import type { NotificationApi } from "./useNotifications";

const STRATEGY_KEY = "git-hunk.sync.strategy";
const STRATEGIES: PullStrategy[] = ["merge", "rebase", "ff_only"];
/** 网络等待超过该时长后，在进度通知里提示网络较慢。 */
export const REMOTE_SLOW_HINT_MS = 20_000;

/** 同步/拉取的整合策略偏好，默认普通合并（与后端 `sync()` 一致）。 */
export function readSyncStrategy(): PullStrategy {
  try {
    const raw = localStorage.getItem(STRATEGY_KEY);
    if (raw && (STRATEGIES as string[]).includes(raw)) return raw as PullStrategy;
  } catch {
    // 本地存储不可用时退回默认值，不影响功能。
  }
  return "merge";
}

export function writeSyncStrategy(strategy: PullStrategy): void {
  try {
    localStorage.setItem(STRATEGY_KEY, strategy);
  } catch {
    // 忽略：偏好写不进去只是下次回到默认值。
  }
}

export interface ConfirmInput {
  title: string;
  message: string;
  detail?: string;
}

interface RemoteActionDeps {
  api: RepositoryApi;
  status: RepoStatus | null;
  notify: NotificationApi["notify"];
  refresh: () => Promise<void>;
  reloadHistory: () => Promise<void>;
  /** 打开冲突解决工作区。 */
  onResolveConflicts?: () => void;
  /** 打开仓库与分组管理中心（未配置远端时用）。 */
  onOpenCatalog?: () => void;
  /** 打开高级表单：需要指定 remote/分支/策略时才走。 */
  onOpenAdvanced?: (action: RemoteAction) => void;
  /** 多远端时让用户选一个；返回 null 表示取消。 */
  pickRemote?: (names: string[]) => Promise<string | null>;
  /** 危险操作确认；缺省时视为确认。 */
  confirm?: (input: ConfirmInput) => Promise<boolean>;
}

export interface FetchScope {
  /** 抓取全部远端；默认 true。 */
  all?: boolean;
  /** 抓取后修剪失效跟踪引用；默认 false。 */
  prune?: boolean;
}

export interface RemoteActionApi {
  sync: () => Promise<void>;
  pull: (strategy?: PullStrategy) => Promise<void>;
  push: () => Promise<void>;
  publish: () => Promise<void>;
  pushForce: () => Promise<void>;
  fetch: (scope?: FetchScope) => Promise<void>;
  /** 该工作区是否有远端动作在运行（路径按 workspaceIdentity 归一）。 */
  isBusy: (workspace: string | null) => boolean;
}

function describeError(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  return raw.replace(/^(state error:\s*|git error:\s*)/i, "").trim();
}

const PAUSED_OUTCOMES = new Set(["conflicted", "rebase_paused", "needs_commit"]);
type NoticeHandle = ReturnType<NotificationApi["notify"]>;

export function useRemoteActions(deps: RemoteActionDeps): RemoteActionApi {
  const { api, status, notify, refresh, reloadHistory } = deps;
  const workdir = status?.workdir ?? null;
  const branch = status?.branch ?? null;

  const flight = useRef(new Set<string>());
  // flight 是唯一事实来源；这个版本号只负责让订阅它的组件重新渲染。
  const [, setBusyVersion] = useState(0);
  // 自引用回调用 ref：让「重试」永远指向最新的一次实现，避免 useCallback 依赖自引用。
  const retry = useRef<{
    sync?: () => Promise<void>;
    pull?: (strategy?: PullStrategy) => Promise<void>;
    push?: () => Promise<void>;
    publish?: () => Promise<void>;
    fetch?: (scope?: FetchScope) => Promise<void>;
  }>({});

  const note = useCallback(
    (kind: "info" | "error", text: string) => notify({ kind, text, source: workdir }),
    [notify, workdir],
  );

  /** 失败分类：把「下一步该点哪里」直接挂到通知上，而不是留给用户自己找。 */
  const reportFailure = useCallback(
    async (
      handle: Pick<NoticeHandle, "close"> | null,
      label: string,
      error: unknown,
      onRetry?: () => Promise<void>,
    ) => {
      handle?.close();
      if (isCancelledAction(error)) return;
      const message = describeError(error);

      let conflicted = false;
      let operation = false;
      try {
        const fresh = await api.status();
        conflicted = [...fresh.staged, ...fresh.unstaged].some(
          (file) => file.status === "conflicted",
        );
        operation = Boolean(fresh.operation);
      } catch {
        // status 读不到时按普通失败处理，仍然给出重试入口。
      }
      recordGitOutput({
        workspace: workdir ?? "",
        label,
        stdout: "",
        stderr: message,
        ok: false,
      });

      const actions: { label: string; run: () => void | Promise<void> }[] = [];
      if (conflicted || operation) {
        if (deps.onResolveConflicts) {
          actions.push({ label: "解决冲突", run: () => deps.onResolveConflicts?.() });
        }
        actions.push({
          label: "中止当前操作",
          run: async () => {
            try {
              await api.abortOperation();
              await refresh();
              await reloadHistory();
              note("info", "已中止当前 Git 操作");
            } catch (abortError) {
              note("error", `中止操作失败：${describeError(abortError)}`);
            }
          },
        });
      } else if (onRetry) {
        // 普通 Push 被拒时只重试 Push，不隐式升级成 Sync / 强推。
        actions.push({ label: "重试", run: onRetry });
      }
      if (!deps.onResolveConflicts && deps.onOpenCatalog && /remote|远端/i.test(message)) {
        actions.push({ label: "打开仓库管理", run: () => deps.onOpenCatalog?.() });
      }

      notify({
        kind: "error",
        text: `${label}失败：${message.split("\n")[0]}`,
        detail: message.split("\n").slice(1).join("\n") || undefined,
        source: workdir,
        actions,
      });
    },
    [api, deps, note, notify, refresh, reloadHistory, workdir],
  );

  /**
   * 进度通知必须随操作一起收尾：成功时转成普通通知，失败时交给 reportFailure
   * 关闭并显示错误。成功回调或任务在收尾前意外抛错时，由 finally 关闭进度通知。
   */
  const trackProgress = useCallback(
    async <T,>(
      handle: NoticeHandle,
      label: string,
      task: () => Promise<T>,
      completion: (value: T) => { text: string; detail?: string },
      onRetry?: () => Promise<void>,
    ): Promise<T | undefined> => {
      let settled = false;
      let hintTimer: ReturnType<typeof setTimeout> | undefined;
      const cancelAction = {
        label: "取消",
        run: async () => {
          if (!workdir) return;
          try {
            await api.cancelOperationForWorkspace(workdir);
          } catch (error) {
            notify({
              kind: "error",
              text: `取消操作失败：${describeError(error)}`,
              source: workdir,
            });
          }
        },
      };
      // 进度通知从一开始就可取消；点击后通知会被关闭，任务仍走原有的取消错误收尾路径。
      handle.update({ actions: [cancelAction] });
      hintTimer = setTimeout(() => {
        handle.update({
          text: `${label}仍在等待网络响应（网络较慢，可取消）`,
          actions: [cancelAction],
        });
      }, REMOTE_SLOW_HINT_MS);
      try {
        const value = await task();
        handle.update({ ...completion(value), progress: false, actions: [] });
        settled = true;
        return value;
      } catch (error) {
        // reportFailure 会先关闭进度通知，再异步读取状态决定「重试 / 解决冲突」。
        settled = true;
        await reportFailure(handle, label, error, onRetry);
        return undefined;
      } finally {
        if (hintTimer !== undefined) clearTimeout(hintTimer);
        if (!settled) handle.close();
      }
    },
    [api, notify, reportFailure, workdir],
  );

  // 公开入口各自负责并发保护；嵌套调用（push → publish、pull → publish）必须走
  // 不带 guard 的内部实现，否则会被外层还在占用 flight 的 guard 当成「正在进行」。
  const guard = useCallback(
    async (label: string, task: () => Promise<void>) => {
      if (!workdir) {
        notify({ kind: "error", text: "请先打开 Git 仓库", source: null });
        return;
      }
      const key = workspaceIdentity(workdir);
      if (flight.current.has(key)) {
        notify({ kind: "error", text: `${label}正在进行，请等待完成或取消`, source: workdir });
        return;
      }
      flight.current.add(key);
      setBusyVersion((version) => version + 1);
      try {
        await task();
      } finally {
        flight.current.delete(key);
        setBusyVersion((version) => version + 1);
      }
    },
    [notify, workdir],
  );

  const afterSuccess = useCallback(async () => {
    if (!api.isCurrent()) return;
    try {
      await refresh();
      await reloadHistory();
    } catch (error) {
      // 刷新属于成功后的收尾，不能把已经成功的发布/同步改判成失败，也不能占住 loading。
      if (!isCancelledAction(error)) {
        note("error", `刷新仓库状态失败：${describeError(error)}`);
      }
    }
  }, [api, note, refresh, reloadHistory]);

  // ---------------------------------------------------------------------------
  // 同步：一次调用完成 fetch → 整合 → push；无上游时后端自动退化为发布分支。
  // ---------------------------------------------------------------------------
  const sync = useCallback(
    () =>
      guard("同步", async () => {
        const handle = notify({
          kind: "info",
          text: `正在同步 ${branch ?? "当前分支"}…`,
          progress: true,
          source: workdir,
        });
        await trackProgress(
          handle,
          "同步",
          async () => {
            const result = await api.sync(readSyncStrategy());
            recordGitOutput({
              workspace: workdir ?? "",
              label: "同步",
              stdout: result.stdout,
              stderr: result.stderr,
              ok: true,
            });
            void afterSuccess();
            return result;
          },
          (result) => ({
            text: `已同步 ${branch ?? "当前分支"}`,
            detail: summarize(result.stdout),
          }),
          () => retry.current.sync!(),
        );
      }),
    [afterSuccess, api, branch, guard, notify, trackProgress, workdir],
  );

  // ---------------------------------------------------------------------------
  // 拉取：固定远端 OID 后整合，不推送。
  // ---------------------------------------------------------------------------
  const pull = useCallback(
    (strategy: PullStrategy = readSyncStrategy()) =>
      guard("拉取", async () => {
        let options: Awaited<ReturnType<RepositoryApi["remoteOptions"]>>;
        try {
          options = await api.remoteOptions();
        } catch (error) {
          await reportFailure(
            null,
            "拉取",
            error,
            () => retry.current.pull?.(strategy) ?? Promise.resolve(),
          );
          return;
        }
        if (!options.has_upstream) {
          notify({
            kind: "error",
            text: "当前分支还没有上游分支，无法拉取",
            source: workdir,
            actions: [
              { label: "发布分支", run: () => retry.current.publish?.() },
              ...(deps.onOpenAdvanced
                ? [{ label: "高级…", run: () => deps.onOpenAdvanced?.("pull") }]
                : []),
            ],
          });
          return;
        }
        const remote = options.pull_remote ?? options.push_remote;
        const source =
          options.pull_branch ?? options.local.reference.replace(/^refs\/heads\//, "");
        if (!remote || !source) {
          notify({
            kind: "error",
            text: "无法确定拉取来源，请使用高级表单指定远端与分支",
            source: workdir,
            actions: deps.onOpenAdvanced
              ? [{ label: "高级…", run: () => deps.onOpenAdvanced?.("pull") }]
              : [],
          });
          return;
        }
        const handle = notify({
          kind: "info",
          text: `正在拉取 ${remote}/${source} → ${branch ?? "当前分支"}…`,
          progress: true,
          source: workdir,
        });
        await trackProgress(
          handle,
          "拉取",
          async () => {
            const plan = await api.preparePull(remote, source, strategy);
            const result = await api.applyPull(plan);
            recordGitOutput({
              workspace: workdir ?? "",
              label: "拉取",
              stdout: result.stdout,
              stderr: result.error ?? "",
              ok: !result.error,
            });
            void afterSuccess();
            if (PAUSED_OUTCOMES.has(result.outcome)) {
              throw new Error(result.error ?? `整合暂停：${result.outcome}`);
            }
            return result;
          },
          (result) => ({
            text: `已拉取 ${remote}/${source}`,
            detail: pullOutcomeText(result.outcome),
          }),
          () => retry.current.pull?.(strategy) ?? Promise.resolve(),
        );
      }),
    [afterSuccess, api, branch, deps, guard, notify, reportFailure, trackProgress, workdir],
  );

  // ---------------------------------------------------------------------------
  // 推送：无上游时自动转发布，其余情况按当前上游推送。
  // ---------------------------------------------------------------------------
  const push = useCallback(
    () =>
      guard("推送", async () => {
        let options: Awaited<ReturnType<RepositoryApi["remoteOptions"]>>;
        try {
          options = await api.remoteOptions();
        } catch (error) {
          await reportFailure(null, "推送", error, () => retry.current.push!());
          return;
        }
        if (!options.has_upstream) {
          await retry.current.publish?.();
          return;
        }
        const remote = options.push_remote ?? options.pull_remote;
        const target =
          options.push_branch ?? options.local.reference.replace(/^refs\/heads\//, "");
        if (!remote || !target) {
          notify({
            kind: "error",
            text: "无法确定推送目标，请使用高级表单指定远端与分支",
            source: workdir,
            actions: deps.onOpenAdvanced
              ? [{ label: "高级…", run: () => deps.onOpenAdvanced?.("push") }]
              : [],
          });
          return;
        }
        const handle = notify({
          kind: "info",
          text: `正在推送 ${branch ?? "当前分支"} → ${remote}/${target}…`,
          progress: true,
          source: workdir,
        });
        await trackProgress(
          handle,
          "推送",
          async () => {
            const plan = await api.preparePush(remote, target, "normal", false);
            const result = await api.applyPush(plan);
            recordGitOutput({
              workspace: workdir ?? "",
              label: "推送",
              stdout: result.stdout,
              stderr: result.error ?? "",
              ok: result.outcome === "pushed",
            });
            void afterSuccess();
            if (result.outcome !== "pushed") {
              throw new Error(result.error ?? `推送未完成：${result.outcome}`);
            }
            return result;
          },
          (result) => ({
            text: `已推送 ${branch ?? "当前分支"} → ${remote}/${target}`,
            detail: summarize(result.stdout),
          }),
          () => retry.current.push!(),
        );
      }),
    [afterSuccess, api, branch, deps, guard, notify, reportFailure, trackProgress, workdir],
  );

  // ---------------------------------------------------------------------------
  // 发布：单远端直接发，多远端先用 QuickPick 选一个。
  // ---------------------------------------------------------------------------
  const runPublish = useCallback(
    async () => {
        let remotes: Awaited<ReturnType<RepositoryApi["remotes"]>>;
        try {
          remotes = await api.remotes();
        } catch (error) {
          await reportFailure(null, "发布分支", error, () => retry.current.publish!());
          return;
        }
        if (!remotes.length) {
          notify({
            kind: "error",
            text: "尚未配置远程仓库，请先在仓库管理中添加 remote",
            source: workdir,
            actions: deps.onOpenCatalog
              ? [{ label: "打开仓库管理", run: () => deps.onOpenCatalog?.() }]
              : [],
          });
          return;
        }
        let remote: string | null = remotes.length === 1 ? remotes[0].name : null;
        if (!remote) {
          if (!deps.pickRemote) {
            notify({ kind: "error", text: "存在多个远端，请使用高级表单指定推送目标", source: workdir });
            return;
          }
          let picked: string | null;
          try {
            picked = await deps.pickRemote(remotes.map((item) => item.name));
          } catch (error) {
            await reportFailure(null, "发布分支", error, () => retry.current.publish!());
            return;
          }
          if (!picked) return;
          remote = picked;
        }
        const handle = notify({
          kind: "info",
          text: `正在发布 ${branch ?? "当前分支"} → ${remote}…`,
          progress: true,
          source: workdir,
        });
        await trackProgress(
          handle,
          "发布分支",
          async () => {
            const result = await api.publishBranch(remote);
            recordGitOutput({
              workspace: workdir ?? "",
              label: "发布分支",
              stdout: result.stdout,
              stderr: result.stderr,
              ok: true,
            });
            void afterSuccess();
            return result;
          },
          (result) => ({
            text: `已发布 ${branch ?? "当前分支"} → ${remote}/${branch ?? ""}`,
            detail: summarize(result.stdout),
          }),
          () => retry.current.publish!(),
        );
    },
    [afterSuccess, api, branch, deps, notify, reportFailure, trackProgress, workdir],
  );
  const publish = useCallback(() => guard("发布分支", runPublish), [guard, runPublish]);

  // ---------------------------------------------------------------------------
  // 强推：必须让用户看到远端当前版本，所以保留一次确认。
  // ---------------------------------------------------------------------------
  const pushForce = useCallback(
    () =>
      guard("强制推送", async () => {
        let options: Awaited<ReturnType<RepositoryApi["remoteOptions"]>>;
        try {
          options = await api.remoteOptions();
        } catch (error) {
          await reportFailure(null, "强制推送", error);
          return;
        }
        const remote = options.push_remote ?? options.pull_remote;
        const target =
          options.push_branch ?? options.local.reference.replace(/^refs\/heads\//, "");
        if (!remote || !target) {
          deps.onOpenAdvanced?.("pushForce");
          return;
        }
        const handle = notify({
          kind: "info",
          text: `正在核对 ${remote}/${target} 的远端版本…`,
          progress: true,
          source: workdir,
        });
        let plan;
        let settled = false;
        try {
          plan = await api.preparePush(remote, target, "force", false);
          settled = true;
          handle.close();
        } catch (error) {
          settled = true;
          await reportFailure(handle, "强制推送", error);
          return;
        } finally {
          if (!settled) handle.close();
        }
        const confirmed = deps.confirm
          ? await deps.confirm({
              title: "强制推送？",
              message: `将以本地 ${branch ?? "HEAD"} 覆盖 ${remote}/${target}，可能丢弃远端提交。`,
              detail: `远端当前版本：${plan.remote_oid?.slice(0, 8) ?? "不存在（将新建）"} · 本地版本：${plan.local.oid.slice(0, 8)}`,
            })
          : true;
        if (!confirmed) return;
        const running = notify({
          kind: "info",
          text: `正在强制推送 → ${remote}/${target}…`,
          progress: true,
          source: workdir,
        });
        await trackProgress(
          running,
          "强制推送",
          async () => {
            const result = await api.applyPush(plan);
            recordGitOutput({
              workspace: workdir ?? "",
              label: "强制推送",
              stdout: result.stdout,
              stderr: result.error ?? "",
              ok: result.outcome === "pushed",
            });
            void afterSuccess();
            if (result.outcome !== "pushed") {
              throw new Error(result.error ?? `推送未完成：${result.outcome}`);
            }
            return result;
          },
          () => ({ text: `已强制推送 → ${remote}/${target}` }),
        );
      }),
    [afterSuccess, api, branch, deps, guard, notify, reportFailure, trackProgress, workdir],
  );

  const fetch = useCallback(
    (scope: FetchScope = {}) =>
      guard("抓取", async () => {
        const all = scope.all ?? true;
        const prune = scope.prune ?? false;
        const handle = notify({
          kind: "info",
          text: all ? "正在从所有远端抓取…" : "正在从默认远端抓取…",
          progress: true,
          source: workdir,
        });
        await trackProgress(
          handle,
          "抓取",
          async () => {
            const result = await api.fetch(undefined, { all, prune });
            recordGitOutput({
              workspace: workdir ?? "",
              label: "抓取",
              stdout: result.stdout,
              stderr: result.stderr,
              ok: true,
            });
            void afterSuccess();
            return result;
          },
          (result) => ({ text: "抓取完成", detail: summarize(result.stdout) }),
          () => retry.current.fetch!(),
        );
      }),
    [afterSuccess, api, guard, notify, trackProgress, workdir],
  );

  retry.current = { sync, pull, push, publish: runPublish, fetch };

  const isBusy = useCallback(
    (workspace: string | null) =>
      workspace !== null && flight.current.has(workspaceIdentity(workspace)),
    [],
  );

  return { sync, pull, push, publish, pushForce, fetch, isBusy };
}

function summarize(stdout: string): string | undefined {
  const text = stdout.trim();
  if (!text) return undefined;
  const lines = text.split("\n").filter(Boolean);
  return lines.slice(-3).join("\n");
}

function pullOutcomeText(outcome: string): string | undefined {
  const map: Record<string, string> = {
    up_to_date: "已是最新，无需整合",
    fast_forwarded: "已快进到远端版本",
    merged: "已合并远端提交",
    rebased: "已变基到远端版本",
  };
  return map[outcome];
}
