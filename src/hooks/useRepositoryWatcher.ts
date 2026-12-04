import { useEffect, useRef, type RefObject } from "react";
import { sameWorkspace } from "../utils/workspaceIdentity";
import { useTauriEvent } from "./useTauriEvent";

export function useRepositoryWatcher(
  workspace: string | null,
  busy: RefObject<boolean>,
  onActiveChange: () => Promise<void>,
  onOtherChange: () => Promise<void>,
  onError: (error: unknown) => void,
) {
  const callbacks = useRef({ onActiveChange, onOtherChange, onError });
  callbacks.current = { onActiveChange, onOtherChange, onError };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const needsActiveRefresh = useRef(false);
  const running = useRef(false);
  const rerun = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    generation.current++;
    needsActiveRefresh.current = false;
    return () => {
      mounted.current = false;
      generation.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [workspace]);

  const flush = async () => {
    timer.current = null;
    if (!mounted.current) return;
    if (busy.current) {
      timer.current = setTimeout(() => void flush(), 350);
      return;
    }
    if (running.current) {
      rerun.current = true;
      return;
    }
    const currentGeneration = generation.current;
    const active = needsActiveRefresh.current;
    needsActiveRefresh.current = false;
    running.current = true;
    try {
      await (active
        ? callbacks.current.onActiveChange()
        : callbacks.current.onOtherChange());
    } catch (error) {
      if (currentGeneration === generation.current)
        callbacks.current.onError(error);
    } finally {
      running.current = false;
      if (mounted.current && rerun.current) {
        rerun.current = false;
        timer.current = setTimeout(() => void flush(), 350);
      }
    }
  };
  useTauriEvent<string>("repo://changed", (event) => {
    if (
      !event.payload ||
      (workspace && sameWorkspace(event.payload, workspace))
    )
      needsActiveRefresh.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 350);
  });
}
