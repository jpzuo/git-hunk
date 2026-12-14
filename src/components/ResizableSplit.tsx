import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { Group, Panel, Separator, usePanelRef, type Layout, type LayoutChangedMeta } from "react-resizable-panels";
import { usePanelSizePreference } from "../hooks/usePanelSizePreference";

interface Props {
  id: "workspace" | "stash" | "file-history";
  orientation: "horizontal" | "vertical";
  label: string;
  defaultSize: number;
  unit: "pixels" | "percent";
  minFirstSize: number;
  minSecondSize: number;
  firstVisible?: boolean;
  secondVisible?: boolean;
  first: ReactNode;
  children: ReactNode;
}

/** Two fixed content slots; the library owns resizing and keyboard interaction. */
export function ResizableSplit({ id, orientation, label, defaultSize, unit, minFirstSize, minSecondSize, firstVisible = true, secondVisible = true, first, children }: Props) {
  const horizontal = orientation === "horizontal";
  const { size, save } = usePanelSizePreference(`git-hunk.layout.${id}`, defaultSize, unit === "pixels" ? minFirstSize : 0, unit === "percent" ? 100 : Infinity);
  const firstPanel = usePanelRef();
  const secondPanel = usePanelRef();
  const container = useRef<HTMLDivElement>(null);
  const firstId = `${id}-first`;
  const preferredSize = () => unit === "pixels" ? size.current! : `${size.current}%`;

  // Reapply the preference when the container changes size, including after a temporary clamp.
  // No React state or storage writes are involved while resizing the container.
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    let frame = 0;
    let previous = -1;
    const apply = () => {
      const dimension = horizontal ? element.clientWidth : element.clientHeight;
      if (!dimension || dimension === previous) return;
      previous = dimension;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => firstPanel.current?.resize(firstVisible ? (!secondVisible ? "100%" : preferredSize()) : 0));
    };
    if (!horizontal && secondVisible) secondPanel.current?.resize("32%");
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    apply();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [horizontal, firstVisible, secondVisible, firstPanel, secondPanel, size, unit]);

  const remember = useCallback((layout: Layout, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction || !firstVisible) return;
    const pixels = firstPanel.current?.getSize().inPixels;
    const value = unit === "pixels" ? pixels === undefined ? undefined : Math.round(pixels) : (meta.requestedLayout ?? layout)[firstId];
    if (value !== undefined) save(value);
  }, [firstVisible, firstPanel, firstId, save, unit]);

  const reset = () => {
    save(defaultSize);
    firstPanel.current?.resize(unit === "pixels" ? defaultSize : `${defaultSize}%`);
  };

  return (
    <Group
      id={`${id}-split`} orientation={orientation} elementRef={container}
      className="min-h-0 min-w-0 flex-1" disabled={!firstVisible}
      resizeTargetMinimumSize={{ fine: 6, coarse: 20 }} onLayoutChanged={remember}
    >
      <Panel
        id={firstId} panelRef={firstPanel} defaultSize={firstVisible ? preferredSize() : 0}
        minSize={firstVisible ? minFirstSize : 0} maxSize={firstVisible ? undefined : 0}
        groupResizeBehavior={horizontal ? "preserve-pixel-size" : "preserve-relative-size"}
        className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
        style={{ overflow: "hidden" }}
      >{first}</Panel>
      <Separator
        id={`${id}-separator`} aria-label={label} title={`${label}（双击恢复默认）`}
        className="panel-separator" style={firstVisible && secondVisible ? { flexBasis: 6 } : { display: "none", flexBasis: 0 }}
        disabled={!firstVisible || !secondVisible} disableDoubleClick onDoubleClick={reset}
      />
      <Panel id={`${id}-second`} panelRef={secondPanel} minSize={secondVisible ? minSecondSize : 0} maxSize={secondVisible ? undefined : 0} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden" style={{ overflow: "hidden" }}>
        {children}
      </Panel>
    </Group>
  );
}
