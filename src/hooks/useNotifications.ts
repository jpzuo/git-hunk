/**
 * 通知栈：VS Code 的「进度通知 + 操作按钮」在 Web 端的等价物。
 *
 * 与旧的单条 toast 相比：
 * - 可以同时存在多条（网络操作失败时不会互相覆盖）；
 * - `progress` 通知常驻，直到调用方显式关闭；
 * - 可以挂动作按钮，把「同步失败 → 去解决冲突」这类下一步直接放在通知上。
 */

import { useCallback, useRef, useState } from "react";
import type { AppNotification, NotificationAction, NotificationInput } from "../types";

/** 无动作的普通提示自动消失时长；错误留久一点。 */
const AUTO_DISMISS = { info: 2500, error: 6000 } as const;
const MAX_VISIBLE = 3;

type Timer = ReturnType<typeof setTimeout>;

export interface NotificationApi {
  notifications: AppNotification[];
  /** 富通知入口：支持进度、动作、工作区归属。返回通知 id 与更新/关闭函数。 */
  notify: (input: NotificationInput) => {
    id: string;
    update: (patch: Partial<NotificationInput>) => void;
    close: () => void;
  };
  showToast: (kind: "info" | "error", text: string) => void;
  dismiss: (id: string) => void;
  clear: () => void;
}

export function useNotifications(): NotificationApi {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const timers = useRef(new Map<string, Timer>());
  const sequence = useRef(0);

  const clearTimer = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      clearTimer(id);
      setNotifications((list) => list.filter((item) => item.id !== id));
    },
    [clearTimer],
  );

  const schedule = useCallback(
    (id: string, kind: "info" | "error", sticky: boolean) => {
      clearTimer(id);
      if (sticky) return;
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          setNotifications((list) => list.filter((item) => item.id !== id));
        }, AUTO_DISMISS[kind]),
      );
    },
    [clearTimer],
  );

  const notify = useCallback(
    (input: NotificationInput) => {
      const id = input.id ?? `notification-${++sequence.current}`;
      const actions: NotificationAction[] = input.actions ?? [];
      const sticky = Boolean(input.progress) || actions.length > 0;
      const entry: AppNotification = {
        id,
        kind: input.kind,
        text: input.text,
        detail: input.detail,
        progress: input.progress,
        actions,
        source: input.source ?? null,
      };
      setNotifications((list) => {
        const next = [entry, ...list.filter((item) => item.id !== id)];
        // 正在进行的操作不能被普通提示挤掉，优先保留进度通知。
        return next.length <= MAX_VISIBLE
          ? next
          : next.filter((item, index) => index < MAX_VISIBLE || item.progress);
      });
      schedule(id, input.kind, sticky);
      return {
        id,
        update: (patch: Partial<NotificationInput>) => {
          setNotifications((list) =>
            list.map((item) => (item.id === id ? { ...item, ...patch, id } : item)),
          );
          schedule(id, patch.kind ?? input.kind, Boolean(patch.progress) || (patch.actions ?? actions).length > 0);
        },
        close: () => dismiss(id),
      };
    },
    [dismiss, schedule],
  );

  const showToast = useCallback(
    (kind: "info" | "error", text: string) => {
      notify({ kind, text });
    },
    [notify],
  );

  const clear = useCallback(() => {
    for (const id of [...timers.current.keys()]) clearTimer(id);
    setNotifications([]);
  }, [clearTimer]);

  return { notifications, notify, showToast, dismiss, clear };
}
