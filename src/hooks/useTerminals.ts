import { useCallback, useEffect, useRef, useState } from "react";
import type { RepositoryApi } from "../api";
import type { TerminalExitEvent, TerminalOutputEvent, TerminalSession } from "../types";
import { sameWorkspace, workspaceIdentity } from "../utils/workspaceIdentity";
import { useTauriEvent } from "./useTauriEvent";

export interface TerminalRecord extends TerminalSession {
  output: string;
  status: "running" | "exited";
  exit_code: number | null;
}

const MAX_TERMINAL_OUTPUT = 500_000;

export function useTerminals(api: RepositoryApi, workspace: string | null, onError: (error: unknown) => void) {
  const [terminals, setTerminals] = useState<TerminalRecord[]>([]);
  const [activeByWorkspace, setActiveByWorkspace] = useState<Record<string, string | null>>({});
  const pendingOutput = useRef(new Map<string, string>());

  const addOutput = useCallback((terminalId: string, data: string) => {
    setTerminals((prev) => {
      const index = prev.findIndex((item) => item.terminal_id === terminalId);
      if (index < 0) {
        const pending = pendingOutput.current.get(terminalId) ?? "";
        pendingOutput.current.set(terminalId, (pending + data).slice(-MAX_TERMINAL_OUTPUT));
        return prev;
      }
      return prev.map((item) => item.terminal_id === terminalId
        ? { ...item, output: (item.output + data).slice(-MAX_TERMINAL_OUTPUT) }
        : item);
    });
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
            next.push({ ...session, output: pendingOutput.current.get(session.terminal_id) ?? "", status: "running", exit_code: null });
            pendingOutput.current.delete(session.terminal_id);
          }
        }
        return next;
      });
    }).catch(onError);
    return () => { current = false; };
  }, [api, workspace, onError]);

  const workspaceKey = workspace ? workspaceIdentity(workspace) : null;
  const activeTerminalId = workspaceKey ? activeByWorkspace[workspaceKey] ?? null : null;
  const openTerminal = useCallback(async () => {
    if (!workspace) return;
    try {
      const session = await api.createTerminal(100, 30);
      const output = pendingOutput.current.get(session.terminal_id) ?? "";
      pendingOutput.current.delete(session.terminal_id);
      setTerminals((prev) => prev.some((item) => item.terminal_id === session.terminal_id)
        ? prev
        : [...prev, { ...session, output, status: "running", exit_code: null }]);
      setActiveByWorkspace((prev) => ({ ...prev, [workspaceIdentity(session.workspace)]: session.terminal_id }));
    } catch (error) { onError(error); }
  }, [api, onError, workspace]);

  const selectTerminal = useCallback((terminalId: string) => {
    const session = terminals.find((item) => item.terminal_id === terminalId);
    if (session) setActiveByWorkspace((prev) => ({ ...prev, [workspaceIdentity(session.workspace)]: terminalId }));
  }, [terminals]);

  const selectScriptRun = useCallback(() => {
    if (workspace) setActiveByWorkspace((prev) => ({ ...prev, [workspaceIdentity(workspace)]: null }));
  }, [workspace]);

  const closeTerminal = useCallback((terminalId: string) => {
    const target = terminals.find((item) => item.terminal_id === terminalId);
    if (!target) return;
    void api.closeTerminal(terminalId).catch(onError);
    setTerminals((prev) => prev.filter((item) => item.terminal_id !== terminalId));
    setActiveByWorkspace((prev) => {
      const key = workspaceIdentity(target.workspace);
      if (prev[key] !== terminalId) return prev;
      const others = terminals.filter((item) => item.workspace === target.workspace && item.terminal_id !== terminalId);
      return { ...prev, [key]: others[others.length - 1]?.terminal_id ?? null };
    });
  }, [api, onError, terminals]);

  const visibleTerminals = terminals.filter((item) => workspace && sameWorkspace(item.workspace, workspace));
  return { terminals: visibleTerminals, activeTerminalId, openTerminal, selectTerminal, selectScriptRun, closeTerminal, addOutput };
}
