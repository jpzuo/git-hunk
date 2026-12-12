import { useEffect, useState, useSyncExternalStore } from "react";
import { checkDocument, documentRevision, getDocument, openDocument, subscribeDocuments } from "./store";
export function useDocument(workspace: string | null, path: string | null, refreshNonce = 0) {
  useSyncExternalStore(subscribeDocuments, documentRevision);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false; setError(null);
    if (workspace && path) void openDocument(workspace, path).catch(cause => { if (!cancelled) setError(String(cause)); });
    return () => { cancelled = true; };
  }, [workspace, path, refreshNonce]);
  const doc = workspace && path ? getDocument(workspace, path) : undefined;
  useEffect(() => {
    const focus = () => { if (doc) void checkDocument(doc); };
    window.addEventListener("focus", focus); return () => window.removeEventListener("focus", focus);
  }, [doc]);
  return { doc: doc?.loading ? undefined : doc, error };
}
