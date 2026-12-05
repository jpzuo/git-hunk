import { useCallback, useEffect, useRef, useState } from "react";
import { createApi } from "../api";
import { isCancelledAction } from "../utils/actionErrors";
import { readWorkspaceSession } from "../utils/workspaceSession";
import { sameWorkspace } from "../utils/workspaceIdentity";
import type { WorkspaceInfo } from "../types";

export function useStartupRestore() {
  const [session] = useState(readWorkspaceSession);
  const [restored, setRestored] = useState<{ info: WorkspaceInfo; requested: string } | null>(null);
  const [failures, setFailures] = useState<{ path: string; error: string }[]>([]);
  const [restoring, setRestoring] = useState(session.paths.length > 0);
  const [attempting, setAttempting] = useState<string | null>(null);
  const interrupted = useRef(false);
  const task = useRef<Promise<{ info: WorkspaceInfo; requested: string } | null> | null>(null);
  const alive = useRef(false);
  const stop = useCallback(() => { interrupted.current = true; setRestoring(false); }, []);
  const isCurrent = useCallback(() => !interrupted.current, []);
  useEffect(() => {
    alive.current = true;
    const frame = requestAnimationFrame(() => performance.mark("workspace-tabs-visible"));
    let subscribed = true;
    // StrictMode re-subscribes to this task; it never starts a second restoration.
    task.current ??= (async () => {
      performance.mark("workspace-restore-start");
      const paths = session.active ? [session.active, ...session.paths.filter(path => !sameWorkspace(path, session.active!))] : session.paths;
      for (const path of paths) {
        if (interrupted.current || !alive.current) break;
        setAttempting(path);
        try {
          const info = await createApi(null).activateWorkspace(path);
          if (interrupted.current) return null;
          return { info, requested: path };
        } catch (error) {
          if (interrupted.current || isCancelledAction(error)) return null;
          if (alive.current) setFailures(current => [...current, { path, error: String(error) }]);
        }
      }
      return null;
    })();
    task.current.then(value => {
      if (subscribed && !interrupted.current) { setRestored(value); setRestoring(false); }
    });
    return () => { subscribed = false; alive.current = false; cancelAnimationFrame(frame); };
  }, [session]);
  return { session, restored, failures, restoring, attempting, stop, isCurrent };
}
