/**
 * 「关于 / 检查更新」弹窗：展示应用信息，并承载手动检查与安装的完整流程。
 */

import React, { useMemo, useState } from "react";
import { Loader2, RefreshCw, Download, CheckCircle2, AlertTriangle, ExternalLink } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { marked } from "marked";
import type { UpdateInfo } from "../types";
import type { CheckResult, UpdaterStatus } from "../updater/useUpdater";
import { progressPercent, type UpdaterProgress } from "../updater/updateUtils";
import { sanitizeMarkdownHtml } from "../utils/sanitizeHtml";
import { APP_NAME, APP_TAGLINE } from "../brand";

const REPO_URL = "https://github.com/jpzuo/git-hunk";
const IDENTIFIER = "com.tauri-app.git-hunk";

interface UpdateDialogProps {
  currentVersion: string | null;
  status: UpdaterStatus;
  info: UpdateInfo | null;
  progress: UpdaterProgress | null;
  error: string | null;
  onClose: () => void;
  onCheck: () => Promise<CheckResult>;
  onInstall: () => Promise<void>;
  onSkip: () => void;
}

type ManualMsg = null | "checking" | "uptodate";

export const UpdateDialog = React.memo(function UpdateDialog({
  currentVersion,
  status,
  info,
  progress,
  error,
  onClose,
  onCheck,
  onInstall,
  onSkip,
}: UpdateDialogProps) {
  const [manualMsg, setManualMsg] = useState<ManualMsg>(null);
  const busy = status === "checking" || status === "downloading" || status === "installing";
  const pct = progressPercent(progress);
  const notesHtml = useMemo(() => {
    if (!info?.body) return "";
    try {
      return sanitizeMarkdownHtml(marked.parse(info.body, { gfm: true, breaks: true }) as string);
    } catch (e) {
      console.error("更新说明 Markdown 解析异常:", e);
      return "";
    }
  }, [info?.body]);

  // 发版说明里只有指向 GitHub 的链接；一律交给系统浏览器打开，避免 WebView 整页跳走。
  const handleNotesClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement | null)?.closest("a");
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) void openUrl(href).catch(() => {});
  };

  const runCheck = async () => {
    setManualMsg("checking");
    const res = await onCheck();
    if (res.ok && !res.update) setManualMsg("uptodate");
    else setManualMsg(null);
  };

  const showAvailable = status === "available" || status === "downloading" || status === "installing" || status === "ready";
  const showUpToDate = status === "idle" && manualMsg === "uptodate";
  const showError = status === "error" && error;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        role="dialog" aria-modal="true" aria-label={`关于 ${APP_NAME} 与更新`}
        className="w-[460px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-3">
          <img src="/app-logo.png" alt={`${APP_NAME} Logo`} className="h-10 w-10 shrink-0 rounded-xl object-contain" draggable={false} />
          <span className="text-[15px] font-semibold text-vsc-fg-bright">{APP_NAME}</span>
        </div>
        <div className="mb-4 text-[12px] text-vsc-fg-muted">
          当前版本 v{currentVersion ?? "…"} · {APP_TAGLINE}
        </div>

        <div className="mb-4 space-y-1 rounded-xl bg-vsc-editor px-3.5 py-2.5 text-[11.5px] text-vsc-fg-muted">
          <div className="flex justify-between gap-2">
            <span>应用标识</span>
            <span className="font-mono text-vsc-fg">{IDENTIFIER}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span>更新通道</span>
            <span className="text-vsc-fg">正式版（v* 标签）</span>
          </div>
        </div>

        {/* 状态区 */}
        {showError && (
          <div className="mb-3 flex items-start gap-2 rounded-xl bg-vsc-danger-soft px-3.5 py-2.5 text-[12px] text-vsc-danger-fg">
            <AlertTriangle size={14} className="mt-[1px] shrink-0" />
            <span className="break-all">检查或安装更新失败：{error}</span>
          </div>
        )}

        {showUpToDate && (
          <div className="mb-3 flex items-center gap-2 rounded-xl bg-vsc-success-soft px-3.5 py-2.5 text-[12px] text-vsc-success-fg">
            <CheckCircle2 size={14} className="shrink-0" />
            已是最新版本
          </div>
        )}

        {showAvailable && info && (
          <div className="mb-3 rounded-xl bg-vsc-success-soft px-3.5 py-3 text-[12px]">
            <div className="mb-1 font-medium text-vsc-fg-bright">
              发现新版本 v{info.version}
              <span className="ml-2 text-[11px] font-normal text-vsc-accent-fg">
                当前 v{info.current_version}
              </span>
            </div>
            {info.body && (
              notesHtml ? (
                <div
                  className="markdown-body update-notes mb-2 max-h-[220px] overflow-auto pr-1"
                  onClick={handleNotesClick}
                  dangerouslySetInnerHTML={{ __html: notesHtml }}
                />
              ) : (
                <div className="mb-2 max-h-[120px] overflow-auto whitespace-pre-wrap text-[11.5px] leading-relaxed text-vsc-fg-muted">
                  {info.body}
                </div>
              )
            )}
            {(status === "downloading" || status === "installing") && (
              <div className="mt-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-vsc-fg-bright/10">
                  <div
                    className="h-full rounded-full bg-vsc-accent-fg transition-[width] duration-150"
                    style={{ width: `${pct ?? 5}%` }}
                  />
                </div>
                <div className="mt-1 text-[11px] text-vsc-accent-fg">
                  {status === "installing"
                    ? "正在安装，应用即将重启…"
                    : pct !== null
                      ? `正在下载… ${pct}%`
                      : "正在下载…"}
                </div>
              </div>
            )}
            {status === "ready" && (
              <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-vsc-success-fg">
                <CheckCircle2 size={13} /> 已安装，如未自动重启请手动重启应用。
              </div>
            )}
          </div>
        )}

        {/* 操作区 */}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            className="mr-auto inline-flex cursor-pointer items-center gap-1 border-none bg-transparent px-1 py-1 text-[11.5px] text-vsc-fg-muted transition-colors hover:text-vsc-fg"
            onClick={() => void openUrl(REPO_URL).catch(() => {})}
          >
            <ExternalLink size={12} /> 项目主页
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-lg px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright"
            onClick={onClose}
          >
            关闭
          </button>
          {showAvailable && info && status === "available" && (
            <>
              <button
                type="button"
                className="cursor-pointer rounded-lg px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-fg-bright/10"
                onClick={onSkip}
              >
                忽略此版本
              </button>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-vsc-accent px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover"
                onClick={() => void onInstall()}
              >
                <Download size={13} /> 下载并安装
              </button>
            </>
          )}
          {!showAvailable && (
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-vsc-accent px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-wait disabled:opacity-60"
              disabled={busy}
              onClick={() => void runCheck()}
            >
              {status === "checking" || manualMsg === "checking" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <RefreshCw size={13} />
              )}
              检查更新
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
