import { useCallback, useRef, useState } from "react";
import type { RepositoryApi } from "../api";
import type {
  ScriptItem,
  ScriptRunRecord,
  ScriptOutputEvent,
  ScriptExitEvent,
} from "../types";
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

export function useScriptRuns(
  api: RepositoryApi,
  handleError: (error: unknown) => void,
  onRunStarted: () => void,
) {
  const [scriptRuns, setScriptRuns] = useState<ScriptRunRecord[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const scriptLineSeqRef = useRef(0);
  const handleRunScript = useCallback(
    async (script: ScriptItem) => {
      try {
        const session = await api.runScript(script);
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
        setActiveRunId(session.run_id);
        onRunStarted();
      } catch (e) {
        handleError(e);
      }
    },
    [api, handleError, onRunStarted],
  );

  const handleStopRun = useCallback(
    async (runId: string) => {
      try {
        await api.stopScript(runId);
      } catch (e) {
        handleError(e);
      }
    },
    [api, handleError],
  );

  const handleRestartScript = useCallback(
    async (script: ScriptItem, prevRunId?: string) => {
      if (prevRunId) {
        try {
          await api.stopScript(prevRunId);
        } catch {}
      }
      await handleRunScript(script);
    },
    [api, handleRunScript],
  );

  const handleClearScriptLogs = useCallback((runId: string) => {
    setScriptRuns((prev) =>
      prev.map((r) =>
        r.run_id === runId ? { ...r, lines: [], partial_line: "" } : r,
      ),
    );
  }, []);

  const handleCloseScriptRunTab = useCallback(
    (runId: string) => {
      setScriptRuns((prev) => {
        const target = prev.find((r) => r.run_id === runId);
        if (target?.status === "running") {
          void api.stopScript(runId).catch(() => {});
        }
        const idx = prev.findIndex((r) => r.run_id === runId);
        const next = prev.filter((r) => r.run_id !== runId);
        setActiveRunId((cur) => {
          if (cur !== runId) return cur;
          const pick = next[idx] ?? next[idx - 1] ?? null;
          return pick ? pick.run_id : null;
        });
        return next;
      });
    },
    [api],
  );

  useTauriEvent<ScriptOutputEvent>("script://output", (event) => {
    const { run_id, stream, chunk, workspace } = event.payload;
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
            script: {
              id: run_id,
              name: run_id,
              ecosystem: "make",
              source_label: "",
              source_file: "",
              cwd: ".",
              program: "",
              args: [],
              display_command: "",
              is_long_running: false,
            },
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
            script: {
              id: run_id,
              name: run_id,
              ecosystem: "make",
              source_label: "",
              source_file: "",
              cwd: ".",
              program: "",
              args: [],
              display_command: "",
              is_long_running: false,
            },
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
    activeRunId,
    setActiveRunId,
    handleRunScript,
    handleStopRun,
    handleRestartScript,
    handleClearScriptLogs,
    handleCloseScriptRunTab,
  };
}
