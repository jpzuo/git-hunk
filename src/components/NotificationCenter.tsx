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
      className="pointer-events-none fixed bottom-8 right-4 z-[60] flex w-[380px] max-w-[92vw] flex-col gap-1.5"
      role="region"
      aria-label="通知"
    >
      {notifications.map((item) => (
        <div
          key={item.id}
          role={item.kind === "error" ? "alert" : "status"}
          aria-live={item.kind === "error" ? "assertive" : "polite"}
          className={`pointer-events-auto flex items-start gap-2 rounded-[4px] border px-3 py-2 text-[12px] shadow-[0_6px_20px_rgba(0,0,0,0.55)] ${
            item.kind === "error"
              ? "border-[#f14c4c]/60 bg-[#3a1d1d] text-[#f48771]"
              : "border-[#454545] bg-[#252526] text-[#cccccc]"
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
                    className="cursor-pointer rounded-[2px] border border-[#454545] bg-[#313131] px-2 py-0.5 text-[11px] text-[#cccccc] hover:bg-[#3c3c3c]"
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
                    className="cursor-pointer rounded-[2px] border border-transparent px-2 py-0.5 text-[11px] text-[#4daafc] hover:border-[#454545] hover:bg-[#313131]"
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
            className="shrink-0 cursor-pointer rounded-[2px] p-0.5 text-current opacity-70 hover:bg-black/20 hover:opacity-100"
            onClick={() => onDismiss(item.id)}
          >
            <X size={12} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}