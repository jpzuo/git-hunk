/**
 * 外部文件拖放桥。
 *
 * Tauri 的原生拖放事件发生在 webview 层，无法用 HTML5 的 `dragover` 拿到，
 * 因此这里把「物理像素坐标」换算成 CSS 像素后交给资源面板，
 * 由面板判断指针落在哪一行（复制/移动、自动展开都依赖这个落点）。
 */

import { useEffect, useRef } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

export type ExternalDropPhase = "enter" | "over" | "drop" | "leave";

export interface ExternalDropEvent {
  phase: ExternalDropPhase;
  /** CSS 像素坐标；`leave` 时为 null。 */
  x: number | null;
  y: number | null;
  paths: string[];
}

interface Options {
  enabled: boolean;
  onEvent: (event: ExternalDropEvent) => void;
}

function toCss(x: number, y: number) {
  const ratio = window.devicePixelRatio || 1;
  return { x: x / ratio, y: y / ratio };
}

/** 订阅原生拖放事件；`enabled` 为假时完全不注册，避免抢占其它区域的拖放。 */
export function useExternalDrop({ enabled, onEvent }: Options) {
  const latest = useRef({ onEvent, enabled });
  latest.current = { onEvent, enabled };

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed || !latest.current.enabled) return;
        const payload = event.payload;
        if (payload.type === "leave") {
          latest.current.onEvent({ phase: "leave", x: null, y: null, paths: [] });
          return;
        }
        const { x, y } = toCss(payload.position.x, payload.position.y);
        if (payload.type === "enter") {
          latest.current.onEvent({ phase: "enter", x, y, paths: payload.paths });
        } else if (payload.type === "over") {
          latest.current.onEvent({ phase: "over", x, y, paths: [] });
        } else {
          latest.current.onEvent({ phase: "drop", x, y, paths: payload.paths });
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => console.warn("订阅拖放事件失败:", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled]);
}
