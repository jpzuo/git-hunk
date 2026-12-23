import { useCallback, useEffect, useMemo, useRef } from "react";
import { createApi } from "../api";
import type { DocumentModel } from "../documents/store";
import type { ImportResolution, ImportUnresolvedReason } from "../types";

type ShowToast = (kind: "info" | "error", text: string) => void;
type OpenImport = (path: string) => void;

const UNRESOLVED_MESSAGES: Record<ImportUnresolvedReason, string> = {
  not_found: "未找到对应的本地文件",
  outside_workspace: "目标位于当前工作区之外",
  blocked: "目标路径不可访问",
};

function displaySpecifier(specifier: string): string {
  return specifier.length > 100 ? `${specifier.slice(0, 97)}…` : specifier;
}

/**
 * Resolve an import specifier only after the user deliberately activates it.
 * The returned callback is undefined when the current surface has no way to
 * open the result, so read-only snapshots never expose dead links.
 */
export function useImportNavigation(
  workspace: string | null,
  doc: DocumentModel | null | undefined,
  openImport?: OpenImport,
  showToast?: ShowToast,
): ((specifier: string) => void) | undefined {
  const api = useMemo(() => (workspace ? createApi(workspace) : null), [workspace]);
  const requestRef = useRef(0);
  const liveRef = useRef(true);
  const currentRef = useRef({ doc, openImport, showToast });
  currentRef.current = { doc, openImport, showToast };

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
      requestRef.current += 1;
    };
  }, [api, doc?.key]);

  const activate = useCallback(
    (specifier: string) => {
      const current = currentRef.current;
      if (!api || !current.doc || !current.openImport) return;
      const docKey = current.doc.key;
      const sequence = ++requestRef.current;
      const currentRequest = () =>
        liveRef.current &&
        sequence === requestRef.current &&
        api.isCurrent() &&
        currentRef.current.doc?.key === docKey;

      void api.resolveImport(current.doc.path, specifier)
        .then((result: ImportResolution) => {
          if (!currentRequest()) return;
          const callbacks = currentRef.current;
          if (result.status === "resolved") {
            callbacks.openImport?.(result.path);
            return;
          }
          const label = displaySpecifier(specifier);
          if (result.status === "external") {
            callbacks.showToast?.("info", `“${label}” 不是当前工作区内的文件，无法跳转。`);
            return;
          }
          callbacks.showToast?.("error", `无法解析导入路径 “${label}”：${UNRESOLVED_MESSAGES[result.reason]}。`);
        })
        .catch((cause: unknown) => {
          if (!currentRequest()) return;
          const message = cause instanceof Error ? cause.message : String(cause);
          currentRef.current.showToast?.("error", `解析导入路径失败：${message}`);
        });
    },
    [api],
  );

  return openImport && doc ? activate : undefined;
}
