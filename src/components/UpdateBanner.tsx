/**
 * 「发现新版本」提示条：位于标题栏下方，用于展示更新并触发下载安装。
 */

import React from "react";
import { Download, Sparkles, X, Loader2 } from "lucide-react";
import type { UpdateInfo } from "../types";
import type { UpdaterStatus } from "../updater/useUpdater";
import { progressPercent, type UpdaterProgress } from "../updater/updateUtils";

interface UpdateBannerProps {
  info: UpdateInfo;
  status: UpdaterStatus;
  progress: UpdaterProgress | null;
  onInstall: () => void;
  onSkip: () => void;
  onDismiss: () => void;
}

export const UpdateBanner = React.memo(function UpdateBanner({
  info,
  status,
  progress,
  onInstall,
  onSkip,
  onDismiss,
}: UpdateBannerProps) {
  const busy = status === "downloading" || status === "installing";
  const pct = progressPercent(progress);

  const label =
    status === "installing"
      ? "正在安装，应用即将重启…"
      : status === "downloading"
        ? pct !== null
          ? `正在下载更新… ${pct}%`
          : "正在下载更新…"
        : `发现新版本 v${info.version}`;

  return (
    <div className="flex shrink-0 items-center gap-2.5 border-b border-vsc-border bg-vsc-accent-soft px-3.5 py-1.5 text-[12px] text-vsc-accent-fg">
      <Sparkles size={14} strokeWidth={1.9} className="shrink-0 text-vsc-accent-fg" />
      <span className="shrink-0 font-medium text-vsc-fg-bright">{label}</span>
      {busy && pct !== null && (
        <span className="h-1 w-28 shrink-0 overflow-hidden rounded-full bg-vsc-fg-bright/10">
          <span
            className="block h-full rounded-full bg-vsc-accent-fg transition-[width] duration-150"
            style={{ width: `${pct}%` }}
          />
        </span>
      )}
      {!busy && (
        <span className="truncate text-vsc-accent-fg">
          当前 v{info.current_version}
          {info.body ? ` · ${info.body.split("\n")[0]}` : ""}
        </span>
      )}
      <span className="flex-1" />
      {busy ? (
        <Loader2 size={14} className="animate-spin text-vsc-accent-fg" />
      ) : (
        <>
          <button
            type="button"
            className="cursor-pointer rounded-lg bg-vsc-accent px-2.5 py-[3px] text-[11.5px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover"
            onClick={onInstall}
          >
            <Download size={12} className="mr-1 inline" />
            下载并安装
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-lg bg-transparent px-2.5 py-[3px] text-[11.5px] text-vsc-accent-fg transition-colors hover:bg-vsc-fg-bright/10"
            onClick={onSkip}
            title="不再提示这个版本"
          >
            忽略此版本
          </button>
        </>
      )}
      <button
        type="button"
        className="ml-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-vsc-accent-fg transition-colors hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright"
        onClick={onDismiss}
        title="稍后再说"
      >
        <X size={13} />
      </button>
    </div>
  );
});
