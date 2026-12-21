/** Git 输出面板：查看最近若干条网络/写操作的原始 stdout 与 stderr。 */

import { useSyncExternalStore } from "react";
import { X } from "lucide-react";
import {
  clearGitOutput,
  gitOutputEntries,
  subscribeGitOutput,
} from "../utils/gitOutput";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function GitOutputDialog({ open, onClose }: Props) {
  const entries = useSyncExternalStore(subscribeGitOutput, gitOutputEntries, gitOutputEntries);
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/50 pt-[48px]"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Git 输出"
        className="flex max-h-[80vh] w-[760px] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#272b31] text-[12px] text-[#d4d9df] shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <div className="flex items-center justify-between px-4 py-3">
          <strong>Git 输出</strong>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="cursor-pointer rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[11px] text-[#d4d9df] transition-colors hover:bg-[#2d3239] disabled:opacity-40"
              disabled={entries.length === 0}
              onClick={clearGitOutput}
            >
              清空
            </button>
            <button
              type="button"
              aria-label="关闭"
              className="cursor-pointer rounded-lg p-1.5 text-[#99a2ad] transition-colors hover:bg-white/10 hover:text-white"
              onClick={onClose}
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1">
          {entries.length === 0 ? (
            <div className="py-6 text-center text-[#7f8995]">最近没有 Git 输出记录</div>
          ) : (
            <ol className="flex flex-col gap-2">
              {entries.map((entry) => (
                <li key={entry.id} className="rounded-xl bg-[#1e2226] p-3">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#99a2ad]">
                    <span className={entry.ok ? "text-[#73c991]" : "text-[#f48771]"}>
                      {entry.ok ? "成功" : "失败"} · {entry.label}
                    </span>
                    <span className="truncate">{new Date(entry.at).toLocaleTimeString()}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[#7f8995]" title={entry.workspace}>
                    {entry.workspace}
                  </div>
                  {entry.stdout && (
                    <pre className="mt-1.5 max-h-[220px] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/20 p-2 font-mono text-[11px] text-[#d4d9df]">
                      {entry.stdout}
                    </pre>
                  )}
                  {entry.stderr && (
                    <pre className="mt-1.5 max-h-[220px] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/20 p-2 font-mono text-[11px] text-[#f48771]">
                      {entry.stderr}
                    </pre>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
