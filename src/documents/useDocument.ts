import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { documentRevision, getDocument, openDocument, retainDocument, subscribeDocuments } from "./store";
export function useDocument(workspace: string | null, path: string | null, refreshNonce = 0) {
  useSyncExternalStore(subscribeDocuments, documentRevision);
  const identity = useMemo(() => ({workspace, path}), [workspace, path]);
  const [opened, setOpened] = useState<typeof identity | null>(null);
  const [failure, setFailure] = useState<{identity: typeof identity; message: string} | null>(null);
  useEffect(() => {
    let cancelled = false; setFailure(null);
    const release = workspace && path ? retainDocument(workspace, path) : undefined;
    if (workspace && path) void openDocument(workspace, path)
      .then(() => { if (!cancelled) setOpened(identity); })
      .catch(cause => { if (!cancelled) setFailure({identity, message: String(cause)}); });
    return () => { cancelled = true; release?.(); };
  }, [identity, refreshNonce]);
  const doc = workspace && path ? getDocument(workspace, path) : undefined;
  return { doc: opened !== identity || doc?.loading ? undefined : doc, error: failure?.identity === identity ? failure.message : null };
}
