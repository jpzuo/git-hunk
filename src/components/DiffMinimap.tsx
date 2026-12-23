import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveThemeColor } from "../theme/cssVars";
import { useResolvedTheme } from "../theme/themeStore";

export interface MinimapMarker { from: number; to: number; color: string }
export interface MinimapLayer {
  markers: readonly MinimapMarker[];
}
export interface MinimapViewport { from: number; to: number }
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** Paint only change markers; scrolling moves the lightweight viewport overlay. */
export const DiffMinimap = memo(function DiffMinimap({ layers, viewport, onNavigate, onScrollBy, label = "差异概览尺" }: {
  layers: readonly MinimapLayer[]; viewport: MinimapViewport;
  onNavigate: (ratio: number) => void; onScrollBy: (delta: number) => void; label?: string;
}) {
  const host = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ pointer: number; offset: number } | null>(null);
  const [size, setSize] = useState({ width: 14, height: 0 });
  const [dragging, setDragging] = useState(false);
  const resolvedTheme = useResolvedTheme();
  useLayoutEffect(() => {
    const element = host.current; if (!element) return;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth, height = element.clientHeight;
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = canvas.current; if (!element || !size.height) return;
    // 主题切换后以最新 CSS 变量解析 marker.color 并重绘已有 canvas。
    void resolvedTheme;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    element.width = Math.ceil(size.width * ratio); element.height = Math.ceil(size.height * ratio);
    const context = element.getContext("2d"); if (!context) return;
    context.scale(ratio, ratio);
    context.clearRect(0, 0, size.width, size.height);
    layers.forEach((layer, layerIndex) => {
      for (const marker of layer.markers) {
        const y = clamp(marker.from) * Math.max(0, size.height - 2);
        const height = Math.max(2, (clamp(marker.to) - clamp(marker.from)) * size.height);
        context.fillStyle = resolveThemeColor(marker.color); context.globalAlpha = 0.9;
        const trackWidth = (size.width - 4) / Math.max(1, layers.length);
        context.fillRect(2 + layerIndex * trackWidth, y, trackWidth, height);
      }
    });
    context.globalAlpha = 1;
  }, [layers, resolvedTheme, size]);
  const span = clamp(viewport.to - viewport.from);
  const thumbHeight = Math.min(1, Math.max(span, 18 / Math.max(18, size.height)));
  const thumbTop = Math.min(1 - thumbHeight, clamp(viewport.from));
  const seek = (clientY: number, offset = 0) => {
    const bounds = host.current?.getBoundingClientRect();
    if (bounds?.height) onNavigate(clamp((clientY - bounds.top) / bounds.height - offset));
  };
  return <div ref={host} role="scrollbar" tabIndex={0} aria-label={label} aria-orientation="vertical"
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamp(viewport.from) * 100)}
    className="relative w-[14px] shrink-0 touch-none select-none overflow-hidden border-l border-vsc-border bg-vsc-inset outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-vsc-accent"
    title="点击定位，拖动浏览代码"
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const at = (event.clientY - rect.top) / Math.max(1, rect.height);
      const inside = at >= thumbTop && at <= thumbTop + thumbHeight;
      const center = (viewport.from + viewport.to) / 2;
      // Keep the current viewport under the pointer when grabbing its handle.
      drag.current = { pointer: event.pointerId, offset: inside ? at - center : 0 };
      event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
      if (!inside) seek(event.clientY);
    }}
    onPointerMove={event => { if (drag.current?.pointer === event.pointerId) seek(event.clientY, drag.current.offset); }}
    onPointerUp={event => {
      if (drag.current?.pointer !== event.pointerId) return;
      drag.current = null; setDragging(false); event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
    onPointerCancel={() => { drag.current = null; setDragging(false); }}
    onWheel={event => { onScrollBy(event.deltaY * (event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? size.height : 1)); event.stopPropagation(); }}
    onKeyDown={event => {
      const mid = (viewport.from + viewport.to) / 2, page = Math.max(0.05, span);
      const next = event.key === "Home" ? 0 : event.key === "End" ? 1
        : event.key === "PageDown" ? mid + page : event.key === "PageUp" ? mid - page
        : event.key === "ArrowDown" ? mid + 0.02 : event.key === "ArrowUp" ? mid - 0.02 : null;
      if (next !== null) { event.preventDefault(); onNavigate(clamp(next)); }
    }}>
    <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
    <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 border-y border-vsc-fg-bright/25 ${dragging ? "bg-vsc-fg-bright/20" : "bg-vsc-fg-bright/10"}`}
      style={{ top: `${thumbTop * 100}%`, height: `${thumbHeight * 100}%` }} />
  </div>;
});
