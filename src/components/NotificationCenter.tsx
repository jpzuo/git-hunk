/** 通知栈渲染：进度、错误、动作按钮。对应 VS Code 右下角的 Notification 区域。 */

import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import type { AppNotification } from "../types";

interface Props {
  notifications: AppNotification[];
  onDismiss: (id: string) => void;
  onOpenOutput?: () => void;
}

export function NotificationCenter({ notifications, onDismiss, onOpenOutput }: Props) {
  if (!notifications.length) return null;
  return (
    <div
      className="pointer-events-none fixed bottom-8 right-4 z-[60] flex w-[380px] max-w-[92vw] flex-col gap-2"
      role="region"
      aria-label="通知"
    >
      {notifications.map((item) => (
        <div
          key={item.id}
          role={item.kind === "error" ? "alert" : "status"}
          aria-live={item.kind === "error" ? "assertive" : "polite"}
          className={`pointer-events-auto flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-[12px] shadow-vsc-floating ${
            item.kind === "error"
              ? "bg-vsc-danger-soft text-vsc-danger-fg"
              : "bg-vsc-elevated text-vsc-fg"
          }`}
        >
          <span className="mt-[1px] shrink-0">
            {item.progress ? (
              <Loader2 size={13} className="animate-spin" aria-hidden />
            ) : item.kind === "error" ? (
              <AlertCircle size={13} aria-hidden />
            ) : (
              <CheckCircle2 size={13} aria-hidden />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="break-words whitespace-pre-wrap">{item.text}</div>
            {item.detail && (
              <div className="mt-0.5 break-all text-[11px] opacity-80">{item.detail}</div>
            )}
            {item.actions.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {item.actions.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className="cursor-pointer rounded-lg border-0 bg-vsc-fg-bright/5 px-2.5 py-1 text-[11px] text-vsc-fg transition-colors hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright"
                    onClick={() => {
                      onDismiss(item.id);
                      void action.run();
                    }}
                  >
                    {action.label}
                  </button>
                ))}
                {onOpenOutput && (
                  <button
                    type="button"
                    className="cursor-pointer rounded-lg border-0 bg-transparent px-2.5 py-1 text-[11px] text-vsc-accent-fg transition-colors hover:bg-vsc-fg-bright/10 hover:text-vsc-accent-fg"
                    onClick={onOpenOutput}
                  >
                    查看输出
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="关闭通知"
            className="shrink-0 cursor-pointer rounded-lg p-1 text-current opacity-70 transition-colors hover:bg-vsc-fg-bright/10 hover:opacity-100"
            onClick={() => onDismiss(item.id)}
          >
            <X size={12} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}
