import { useCallback, useRef, useState } from "react";
import type { RepositoryApi } from "../api";
import type {
  ScriptItem,
  ScriptRunRecord,
  ScriptOutputEvent,
  ScriptExitEvent,
} from "../types";
import { sameWorkspace, workspaceIdentity } from "../utils/workspaceIdentity";
import { useTauriEvent } from "./useTauriEvent";
import { stripAnsiCodes } from "../utils/terminalLogFilter";

const MAX_SCRIPT_LOG_LINES = 4000;

function appendScriptChunkToRecord(
  rec: ScriptRunRecord,
  stream: "stdout" | "stderr" | "system",
  chunk: string,
  allocLineId: () => number,
): ScriptRunRecord {
  const normalized = chunk.replace(/\r\n/g, "\n");
  const lines = [...rec.lines];
  let partial = rec.partial_line;

  const segments = normalized.split("\n");
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const crParts = seg.split("\r");
    const lastCr = crParts[crParts.length - 1];
    partial = crParts.length > 1 ? lastCr : `${partial}${lastCr}`;

    if (i < segments.length - 1) {
      lines.push({
        id: allocLineId(),
        stream,
        text: partial,
        plain: stripAnsiCodes(partial),
      });
      partial = "";
    }
  }

  const trimmed =
    lines.length > MAX_SCRIPT_LOG_LINES
      ? lines.slice(lines.length - MAX_SCRIPT_LOG_LINES)
      : lines;

  return {
    ...rec,
    lines: trimmed,
    partial_line: partial,
  };
}

function stubScript(runId: string): ScriptItem {
  return {
    id: runId,
    name: runId,
    ecosystem: "make",
    source_label: "",
    source_file: "",
    cwd: ".",
    program: "",
    args: [],
    display_command: "",
    is_long_running: false,
  };
}

export function useScriptRuns(
  api: RepositoryApi,
  handleError: (error: unknown) => void,
  onRunStarted: () => void,
) {
  const [scriptRuns, setScriptRuns] = useState<ScriptRunRecord[]>([]);
  const [activeByWorkspace, setActiveByWorkspace] = useState<Record<string, string | null>>({});
  const scriptLineSeqRef = useRef(0);
  const closedRunIds = useRef(new Set<string>());
  const launching = useRef(new Set<string>());
  const stopping = useRef(new Set<string>());

  const runsForWorkspace = useCallback(
    (workspace: string | null | undefined) =>
      workspace
        ? scriptRuns.filter((run) => run.workspace && sameWorkspace(run.workspace, workspace))
        : [],
    [scriptRuns],
  );

  const pickAdjacentRun = useCallback(
    (prev: ScriptRunRecord[], removedIndex: number, removeId: string) => {
      const target = prev[removedIndex];
      const workspace = target?.workspace ?? "";
      const sameWorkspaceFilter = (run: ScriptRunRecord) =>
        run.workspace && sameWorkspace(run.workspace, workspace);
      const after = prev.slice(removedIndex + 1).filter(
        (run) =>
          run.run_id !== removeId &&
          sameWorkspaceFilter(run),
      );
      if (after.length) return after[0];
      const before = prev.slice(0, removedIndex).filter(
        (run) => run.run_id !== removeId && sameWorkspaceFilter(run),
      );
      return before[before.length - 1] ?? null;
    },
    [],
  );

  const closeRunRecord = useCallback(
    (runId: string) => {
      closedRunIds.current.add(runId);
      setScriptRuns((prev) => {
        const idx = prev.findIndex((r) => r.run_id === runId);
        if (idx === -1) return prev;
        const target = prev[idx];
        const next = prev.filter((r) => r.run_id !== runId);
        if (target?.workspace) {
          const key = workspaceIdentity(target.workspace);
          const pick = pickAdjacentRun(prev, idx, runId);
          setActiveByWorkspace((current) => {
            if (current[key] !== runId) return current;
            return { ...current, [key]: pick?.run_id ?? null };
          });
        }
        return next;
      });
    },
    [pickAdjacentRun],
  );

  const handleRunScript = useCallback(
    async (script: ScriptItem) => {
      if (launching.current.has(script.id)) return;
      launching.current.add(script.id);
      try {
        const session = await api.runScript(script);
        closedRunIds.current.delete(session.run_id);
        setScriptRuns((prev) => {
          const existing = prev.find((r) => r.run_id === session.run_id);
          if (existing) {
            return prev.map((r) =>
              r.run_id === session.run_id
                ? {
                    ...r,
                    workspace: session.workspace,
                    workdir: session.workdir,
                    script,
                    started_at: session.started_at,
                  }
                : r,
            );
          }
          const created: ScriptRunRecord = {
            run_id: session.run_id,
            workspace: session.workspace,
            workdir: session.workdir,
            script,
            status: "running",
            exit_code: null,
            started_at: session.started_at,
            lines: [
              {
                id: ++scriptLineSeqRef.current,
                stream: "system",
                text: `> ${script.display_command}  (目录: ${script.cwd})`,
              },
            ],
            partial_line: "",
          };
          return [...prev, created];
        });
        if (session.workspace) {
          const key = workspaceIdentity(session.workspace);
          setActiveByWorkspace((prev) => ({ ...prev, [key]: session.run_id }));
        }
        onRunStarted();
      } catch (e) {
        handleError(e);
      } finally {
        launching.current.delete(script.id);
      }
    },
    [api, handleError, onRunStarted],
  );

  const setActiveRunForWorkspace = useCallback(
    (workspace: string | null | undefined, runId: string | null) => {
      if (!workspace) return;
      const key = workspaceIdentity(workspace);
      setActiveByWorkspace((prev) => ({ ...prev, [key]: runId }));
    },
    [],
  );

  const activeRunForWorkspace = useCallback(
    (workspace: string | null | undefined) => {
      if (!workspace) return null;
      const key = workspaceIdentity(workspace);
      const selected = activeByWorkspace[key] ?? null;
      if (!selected) return null;
      const run = scriptRuns.find((item) => item.run_id === selected);
      if (!run || !run.workspace || !sameWorkspace(run.workspace, workspace)) return null;
      return run.run_id;
    },
    [activeByWorkspace, scriptRuns],
  );

  const handleStopRun = useCallback(
    async (runId: string) => {
      if (stopping.current.has(runId)) return;
      stopping.current.add(runId);
      try {
        await api.stopScript(runId);
        closeRunRecord(runId);
      } catch (e) {
        handleError(e);
      } finally {
        stopping.current.delete(runId);
      }
    },
    [api, closeRunRecord, handleError],
  );

  const handleRestartScript = useCallback(
    async (script: ScriptItem, prevRunId?: string) => {
      if (prevRunId) {
        try {
          await api.stopScript(prevRunId);
        } catch {}
        closeRunRecord(prevRunId);
      }
      await handleRunScript(script);
    },
    [api, closeRunRecord, handleRunScript],
  );

  const handleClearScriptLogs = useCallback((runId: string) => {
    setScriptRuns((prev) =>
      prev.map((r) =>
        r.run_id === runId ? { ...r, lines: [], partial_line: "" } : r,
      ),
    );
  }, []);

  /**
   * 关闭脚本输出标签。
   *
   * 运行中的脚本必须先等后端 `stopScript` 成功（结束整棵进程树）再移除 UI 记录，
   * 避免 dev server 等后台服务变成孤儿进程；停止失败时保留标签并交给 onError 提示。
   * 已结束的标签无需再停进程，直接关闭。
   */
  const handleCloseScriptRunTab = useCallback(
    async (runId: string) => {
      const target = scriptRuns.find((r) => r.run_id === runId);
      if (target?.status === "running") {
        // 与「停止」按钮共用同一把锁：停止/关闭并发触发时只发一次 stopScript，
        // 成功后的关闭由先发起的那个调用完成，失败则两边都保留标签。
        if (stopping.current.has(runId)) return;
        stopping.current.add(runId);
        try {
          await api.stopScript(runId);
        } catch (e) {
          handleError(e);
          return;
        } finally {
          stopping.current.delete(runId);
        }
      }
      closeRunRecord(runId);
    },
    [api, closeRunRecord, handleError, scriptRuns],
  );

  useTauriEvent<ScriptOutputEvent>("script://output", (event) => {
    const { run_id, stream, chunk, workspace } = event.payload;
    if (closedRunIds.current.has(run_id)) return;
    const safeStream = stream === "stderr" ? "stderr" : "stdout";
    setScriptRuns((prev) => {
      const idx = prev.findIndex((r) => r.run_id === run_id);
      const alloc = () => ++scriptLineSeqRef.current;
      if (idx === -1) {
        const stub: ScriptRunRecord = appendScriptChunkToRecord(
          {
            run_id,
            workspace: workspace ?? "",
            workdir: "",
            script: stubScript(run_id),
            status: "running",
            exit_code: null,
            started_at: Math.floor(Date.now() / 1000),
            lines: [],
            partial_line: "",
          },
          safeStream,
          chunk,
          alloc,
        );
        return [...prev, stub];
      }
      return prev.map((r) =>
        r.run_id === run_id
          ? appendScriptChunkToRecord(r, safeStream, chunk, alloc)
          : r,
      );
    });
  });
  useTauriEvent<ScriptExitEvent>("script://exit", (event) => {
    const { run_id, workspace, exit_code, success, stopped_by_user } = event.payload;
    if (closedRunIds.current.has(run_id)) return;
    setScriptRuns((prev) => {
      const nextStatus = stopped_by_user
        ? "stopped"
        : success
          ? "success"
          : "failed";
      const summaryLine = stopped_by_user
        ? "[进程已停止]"
        : `[进程已退出，状态码: ${exit_code ?? 0}]`;

      const finishRecord = (r: ScriptRunRecord): ScriptRunRecord => {
        const lines = [...r.lines];
        if (r.partial_line) {
          lines.push({
            id: ++scriptLineSeqRef.current,
            stream: "stdout",
            text: r.partial_line,
          });
        }
        lines.push({
          id: ++scriptLineSeqRef.current,
          stream: "system",
          text: summaryLine,
        });
        return {
          ...r,
          status: nextStatus,
          exit_code,
          ended_at: Math.floor(Date.now() / 1000),
          lines:
            lines.length > MAX_SCRIPT_LOG_LINES
              ? lines.slice(lines.length - MAX_SCRIPT_LOG_LINES)
              : lines,
          partial_line: "",
        };
      };

      if (!prev.some((r) => r.run_id === run_id)) {
        return [
          ...prev,
          finishRecord({
            run_id,
            workspace: workspace ?? "",
            workdir: "",
            script: stubScript(run_id),
            status: nextStatus,
            exit_code,
            started_at: Math.floor(Date.now() / 1000),
            lines: [],
            partial_line: "",
          }),
        ];
      }
      return prev.map((r) => (r.run_id === run_id ? finishRecord(r) : r));
    });
  });

  return {
    scriptRuns,
    runsForWorkspace,
    activeRunForWorkspace,
    setActiveRunForWorkspace,
    handleRunScript,
    handleStopRun,
    handleRestartScript,
    handleClearScriptLogs,
    handleCloseScriptRunTab,
  };
}
