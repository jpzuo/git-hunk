import { useEffect, useRef, type RefObject } from "react";
import { sameWorkspace } from "../utils/workspaceIdentity";
import { refreshDocuments } from "../documents/store";
import { useTauriEvent } from "./useTauriEvent";

/** Keep inactive workspace events until their active view has been refreshed. */
export function useRepositoryWatcher(
  workspace: string | null, busy: RefObject<boolean>,
  onActiveChange: () => Promise<void>, onOtherChange: () => Promise<void>,
  onError: (error: unknown) => void,
) {
  const current = useRef({workspace, onActiveChange, onOtherChange, onError});
  current.current = {workspace, onActiveChange, onOtherChange, onError};
  const pending = useRef(new Map<string, number>());
  const unknown = useRef(false), other = useRef(false), running = useRef(false), mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const schedule = () => {
    if (timer.current === undefined && mounted.current) timer.current = setTimeout(() => void flush(), 100);
  };
  const flush = async () => {
    timer.current = undefined;
    if (!mounted.current) return;
    if (busy.current || running.current) { schedule(); return; }
    const captured = current.current;
    const matches = [...pending.current].filter(([path]) => captured.workspace && sameWorkspace(path, captured.workspace));
    const active = unknown.current || matches.length > 0;
    const refreshOther = other.current;
    if (!active && !refreshOther) return;
    unknown.current = false; other.current = false; running.current = true;
    try {
      if (active) await captured.onActiveChange(); else await captured.onOtherChange();
      // Never consume a newer event or an event for a view that was switched away.
      if (current.current.workspace === captured.workspace) for (const [path, version] of matches) {
        if (pending.current.get(path) === version) pending.current.delete(path);
      }
    } catch (error) {
      if (current.current.workspace === captured.workspace) {
        captured.onError(error);
        for (const [path, version] of matches) if (pending.current.get(path) === version) pending.current.delete(path);
      }
    } finally { running.current = false; schedule(); }
  };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearTimeout(timer.current); timer.current = undefined; }; }, []);
  useEffect(schedule, [workspace]);
  useTauriEvent<string>("repo://changed", event => {
    if (event.payload) {
      pending.current.set(event.payload, (pending.current.get(event.payload) ?? 0) + 1);
      if (!current.current.workspace || !sameWorkspace(event.payload, current.current.workspace)) {
        other.current = true; void refreshDocuments(event.payload);
      }
    } else unknown.current = true;
    schedule();
  });
}
