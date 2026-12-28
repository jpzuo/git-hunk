import { useCallback, useEffect, useRef, useState } from "react";
import type { RepositoryApi } from "../api";
import type { TerminalExitEvent, TerminalOutputEvent, TerminalSession } from "../types";
import { sameWorkspace, workspaceIdentity } from "../utils/workspaceIdentity";
import { useTauriEvent } from "./useTauriEvent";

export interface TerminalRecord extends TerminalSession {
  /** Output kept as chunks so appending never copies the whole history. */
  chunks: string[];
  outputLength: number;
  /** Increases on every append or trim; consumers use it to sync incrementally. */
  outputVersion: number;
  /** Cumulative number of chunks dropped from the front by the output cap. */
  trimmedChunks: number;
  status: "running" | "exited";
  exit_code: number | null;
}

export interface TerminalOutputState { chunks: string[]; outputLength: number; outputVersion: number; trimmedChunks: number }

const MAX_TERMINAL_OUTPUT = 500_000;
// Small chunks are merged into the previous one so the chunk count stays bounded.
const MIN_CHUNK_CHARS = 4096;
// Output events are coalesced for roughly one frame before becoming a state update.
const FLUSH_DELAY_MS = 16;

export const emptyTerminalOutput = (): TerminalOutputState => ({ chunks: [], outputLength: 0, outputVersion: 0, trimmedChunks: 0 });

/** Appends `data` without copying earlier chunks; trims whole leading chunks at the cap. */
export function appendTerminalOutput<T extends TerminalOutputState>(record: T, data: string): T {
  if (!data) return record;
  const chunks = record.chunks.slice();
  const last = chunks.length - 1;
  if (last >= 0 && chunks[last].length < MIN_CHUNK_CHARS) chunks[last] += data;
  else chunks.push(data);
  let length = record.outputLength + data.length;
  let trimmedChunks = record.trimmedChunks;
  while (length > MAX_TERMINAL_OUTPUT && chunks.length > 1) {
    length -= chunks[0].length;
    chunks.shift();
    trimmedChunks++;
  }
  if (length > MAX_TERMINAL_OUTPUT && chunks.length === 1) {
    chunks[0] = chunks[0].slice(-MAX_TERMINAL_OUTPUT);
    length = MAX_TERMINAL_OUTPUT;
  }
  return { ...record, chunks, outputLength: length, outputVersion: record.outputVersion + 1, trimmedChunks };
}

export function useTerminals(api: RepositoryApi, workspace: string | null, onError: (error: unknown) => void) {
  const [terminals, setTerminals] = useState<TerminalRecord[]>([]);
  const [activeByWorkspace, setActiveByWorkspace] = useState<Record<string, string | null>>({});
  /** Output received before the session record exists (or before its list arrives). */
  const pendingOutput = useRef(new Map<string, TerminalOutputState>());
  const terminalsRef = useRef(terminals);
  terminalsRef.current = terminals;
  /** Output buffered since the last coalesced state update, per terminal. */
  const buffered = useRef(new Map<string, TerminalOutputState>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 防止双击“新建终端”同时创建多个会话。 */
  const creating = useRef(false);
  /** 正在等待后端关闭的终端，避免重复点击关闭按钮发出多次请求。 */
  const closing = useRef(new Set<string>());

  const flushBuffered = useCallback(() => {
    flushTimer.current = null;
    const updates = buffered.current;
    if (updates.size === 0) return;
    buffered.current = new Map();
    setTerminals(prev => prev.map(item => {
      const next = updates.get(item.terminal_id);
      return next ? { ...item, ...next } : item;
    }));
  }, []);

  const addOutput = useCallback((terminalId: string, data: string) => {
    const current = buffered.current.get(terminalId)
      ?? terminalsRef.current.find(item => item.terminal_id === terminalId)
      ?? pendingOutput.current.get(terminalId)
      ?? emptyTerminalOutput();
    const next = appendTerminalOutput(current, data);
    if (!terminalsRef.current.some(item => item.terminal_id === terminalId)) pendingOutput.current.set(terminalId, next);
    else buffered.current.set(terminalId, next);
    if (buffered.current.size && flushTimer.current === null) flushTimer.current = setTimeout(flushBuffered, FLUSH_DELAY_MS);
  }, [flushBuffered]);

  /** Takes and clears output recorded before the session was known. */
  const takePendingOutput = useCallback((terminalId: string): TerminalOutputState => {
    const pending = pendingOutput.current.get(terminalId) ?? emptyTerminalOutput();
    pendingOutput.current.delete(terminalId);
    return pending;
  }, []);

  useTauriEvent<TerminalOutputEvent>("terminal://output", (event) => {
    addOutput(event.payload.terminal_id, event.payload.data);
  });
  useTauriEvent<TerminalExitEvent>("terminal://exit", (event) => {
    setTerminals((prev) => prev.map((item) => item.terminal_id === event.payload.terminal_id
      ? { ...item, status: "exited", exit_code: event.payload.exit_code }
      : item));
  });

  useEffect(() => {
    if (!workspace) return;
    let current = true;
    void api.listTerminals(workspace).then((sessions) => {
      if (!current) return;
      setTerminals((prev) => {
        const next = [...prev];
        for (const session of sessions) {
          if (!next.some((item) => item.terminal_id === session.terminal_id)) {
            next.push({ ...session, ...takePendingOutput(session.terminal_id), status: "running", exit_code: null });
          }
        }
        return next;
      });
    }).catch(onError);
    return () => { current = false; };
  }, [api, workspace, onError, takePendingOutput]);

  const workspaceKey = workspace ? workspaceIdentity(workspace) : null;
  const activeTerminalId = workspaceKey ? activeByWorkspace[workspaceKey] ?? null : null;
  const openTerminal = useCallback(async () => {
    if (!workspace || creating.current) return;
    creating.current = true;
    try {
      const session = await api.createTerminal(100, 30);
      setTerminals((prev) => prev.some((item) => item.terminal_id === session.terminal_id)
        ? prev
        : [...prev, { ...session, ...takePendingOutput(session.terminal_id), status: "running", exit_code: null }]);
      setActiveByWorkspace((prev) => ({ ...prev, [workspaceIdentity(session.workspace)]: session.terminal_id }));
    } catch (error) { onError(error); }
    finally { creating.current = false; }
  }, [api, onError, workspace, takePendingOutput]);

  const selectTerminal = useCallback((terminalId: string) => {
    const session = terminals.find((item) => item.terminal_id === terminalId);
    if (session) setActiveByWorkspace((prev) => ({ ...prev, [workspaceIdentity(session.workspace)]: terminalId }));
  }, [terminals]);

  const selectScriptRun = useCallback(() => {
    if (workspace) setActiveByWorkspace((prev) => ({ ...prev, [workspaceIdentity(workspace)]: null }));
  }, [workspace]);

  /**
   * 关闭终端标签。必须先等后端结束该终端的进程树（`closeTerminal`）成功再移除 UI，
   * 否则终端里可能正跑着 dev server 等服务，UI 关掉后进程会变成孤儿；失败时保留标签
   * 并通过 onError 提示。只关闭终端自身，不会误停脚本面板里的运行实例。
   */
  const closeTerminal = useCallback(async (terminalId: string) => {
    // 用移除前的最新列表计算相邻终端；关闭要等待后端，期间列表可能已被其它操作更新。
    const target = terminalsRef.current.find((item) => item.terminal_id === terminalId);
    if (!target) return;
    if (closing.current.has(terminalId)) return;
    closing.current.add(terminalId);
    try {
      await api.closeTerminal(terminalId);
    } catch (error) {
      onError(error);
      return;
    } finally {
      closing.current.delete(terminalId);
    }
    setTerminals((prev) => prev.filter((item) => item.terminal_id !== terminalId));
    setActiveByWorkspace((prev) => {
      const key = workspaceIdentity(target.workspace);
      if (prev[key] !== terminalId) return prev;
      const others = terminalsRef.current.filter(
        (item) => item.terminal_id !== terminalId && sameWorkspace(item.workspace, target.workspace),
      );
      return { ...prev, [key]: others[others.length - 1]?.terminal_id ?? null };
    });
  }, [api, onError]);

  const visibleTerminals = terminals.filter((item) => workspace && sameWorkspace(item.workspace, workspace));
  return { terminals: visibleTerminals, activeTerminalId, openTerminal, selectTerminal, selectScriptRun, closeTerminal, addOutput };
}
