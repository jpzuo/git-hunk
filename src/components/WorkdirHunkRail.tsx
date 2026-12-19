import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Hunk } from "../types";
import { diffColors } from "../utils/diffAppearance";
import type { DiffDocumentRange, DiffGeometry } from "../utils/diffGeometry";
import {
  HUNK_RAIL_CONTROL_HEIGHT,
  HUNK_RAIL_WIDTH,
  hunkRailTone,
  projectHunkRailSides,
  type ProjectedHunkRailRange,
} from "../utils/workdirHunkRail";

interface WorkdirHunkRailProps {
  geometry: DiffGeometry;
  hunks: Hunk[];
  enabled: boolean;
  versionToken?: string | null;
  selectedHunkIndex?: number;
  pending?: boolean;
  onSelectHunk?: (hunkIndex: number, expectedVersion: string) => void;
  onStageHunk?: (hunkIndex: number) => void | Promise<void>;
  onDiscardHunk?: (hunkIndex: number) => void | Promise<void>;
  onRestoreFocus?: () => void;
}

interface RailItem extends ProjectedHunkRailRange {
  hunk: Hunk;
}

interface HunkDocumentRanges {
  hunk: Hunk;
  left: DiffDocumentRange | null;
  right: DiffDocumentRange | null;
}

interface GeometryCache {
  geometry: DiffGeometry;
  hunks: Hunk[];
  versionToken: string | null;
  revision: number;
  ranges: HunkDocumentRanges[];
}

interface RailSnapshot {
  sourceHunks: Hunk[];
  versionToken: string | null;
  enabled: boolean;
  laneCenter: number | null;
  items: RailItem[];
}

const NO_ITEMS: RailItem[] = [];
const INITIAL_SNAPSHOT: RailSnapshot = {
  sourceHunks: [],
  versionToken: null,
  enabled: false,
  laneCenter: null,
  items: NO_ITEMS,
};

const buttonClass = "pointer-events-auto inline-flex h-[22px] w-[18px] shrink-0 cursor-pointer items-center justify-center bg-transparent text-[#a8abb3] transition-colors hover:bg-[#ffffff12] hover:text-[#dfe1e5] focus-visible:z-10 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#6b9bfa] disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-[#a8abb3]";

function sameSnapshot(a: RailSnapshot, b: RailSnapshot): boolean {
  return a.sourceHunks === b.sourceHunks
    && a.versionToken === b.versionToken
    && a.enabled === b.enabled
    && a.laneCenter === b.laneCenter
    && a.items.length === b.items.length
    && a.items.every((item, index) => {
      const next = b.items[index];
      return next.hunk === item.hunk
        && next.controlTop === item.controlTop
        && next.rangeTop === item.rangeTop
        && next.rangeBottom === item.rangeBottom;
    });
}

/** Per-hunk controls in the fixed gutter between the old and working versions. */
export function WorkdirHunkRail({
  geometry,
  hunks,
  enabled,
  versionToken,
  selectedHunkIndex,
  pending = false,
  onSelectHunk,
  onStageHunk,
  onDiscardHunk,
  onRestoreFocus,
}: WorkdirHunkRailProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const focusedInside = useRef(false);
  const geometryRef = useRef(geometry);
  const hunksRef = useRef(hunks);
  const enabledRef = useRef(enabled);
  const versionTokenRef = useRef(versionToken ?? null);
  const restoreFocusRef = useRef(onRestoreFocus);
  geometryRef.current = geometry;
  hunksRef.current = hunks;
  enabledRef.current = enabled;
  versionTokenRef.current = versionToken ?? null;
  restoreFocusRef.current = onRestoreFocus;
  const cacheRef = useRef<GeometryCache | null>(null);
  const updateRef = useRef<() => void>(() => {});
  const [snapshot, setSnapshot] = useState<RailSnapshot>(INITIAL_SNAPSHOT);

  updateRef.current = () => {
    const currentGeometry = geometryRef.current;
    const currentHunks = hunksRef.current;
    const token = versionTokenRef.current;
    const viewport = currentGeometry.readSnapshot();
    let ranges: HunkDocumentRanges[];
    const cache = cacheRef.current;
    if (!cache
      || cache.geometry !== currentGeometry
      || cache.hunks !== currentHunks
      || cache.versionToken !== token
      || cache.revision !== viewport.revision) {
      // Measure each hunk's two versions once per document/layout revision.
      ranges = currentHunks.map(hunk => ({
        hunk,
        left: currentGeometry.measureRange("left", hunk.old_start, hunk.old_lines),
        right: currentGeometry.measureRange("right", hunk.new_start, hunk.new_lines),
      }));
      cacheRef.current = {
        geometry: currentGeometry,
        hunks: currentHunks,
        versionToken: token,
        revision: viewport.revision,
        ranges,
      };
    } else {
      ranges = cache.ranges;
    }
    const items: RailItem[] = [];
    if (enabledRef.current && viewport.viewportHeight > 0) {
      for (const entry of ranges) {
        // Only scrolling changes the offsets here; document coordinates stay valid.
        const projected = projectHunkRailSides([
          { range: entry.left, documentOffset: viewport.leftOffset },
          { range: entry.right, documentOffset: viewport.rightOffset },
        ], viewport.viewportHeight);
        if (projected) items.push({ hunk: entry.hunk, ...projected });
      }
    }
    const next: RailSnapshot = {
      sourceHunks: currentHunks,
      versionToken: token,
      enabled: enabledRef.current,
      laneCenter: viewport.laneCenter,
      items,
    };
    setSnapshot(previous => sameSnapshot(previous, next) ? previous : next);
  };

  useLayoutEffect(() => {
    cacheRef.current = null;
    const unsubscribe = geometry.subscribe(() => updateRef.current());
    updateRef.current();
    return unsubscribe;
  }, [geometry]);

  useLayoutEffect(() => {
    // New hunks, a new version token or a disabled state hide stale controls
    // immediately and re-measure on the next animation frame.
    updateRef.current();
  }, [geometry, hunks, enabled, versionToken]);

  // A pointer press outside the rail means the user deliberately moved on.
  // Disabling a focused button does not press anything, so that case keeps
  // the "return focus to the editor" flag alive for the refresh that follows.
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root || !root.contains(event.target as Node)) focusedInside.current = false;
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, []);

  const token = versionToken ?? null;
  const current = snapshot.sourceHunks === hunks && snapshot.versionToken === token && snapshot.enabled === enabled;
  const visibleItems = current && enabled ? snapshot.items : NO_ITEMS;

  // A successful action can remove the hunk whose button had focus. Keep
  // keyboard focus in the working-copy editor instead of dropping it to <body>.
  useEffect(() => {
    if (!focusedInside.current) return;
    const active = document.activeElement;
    if (rootRef.current?.contains(active)) return;
    focusedInside.current = false;
    if (!active || active === document.body) restoreFocusRef.current?.();
  }, [visibleItems]);

  const selectHunk = (hunk: Hunk) => {
    if (versionToken && onSelectHunk) onSelectHunk(hunk.index, versionToken);
  };
  const focus = (event: FocusEvent<HTMLDivElement>, hunk: Hunk) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    focusedInside.current = true;
    selectHunk(hunk);
  };
  const blur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && !event.currentTarget.contains(next)) focusedInside.current = false;
  };

  const left = snapshot.laneCenter === null
    ? `calc(50% - ${HUNK_RAIL_WIDTH / 2}px)`
    : snapshot.laneCenter - HUNK_RAIL_WIDTH / 2;
  const canSelect = Boolean(versionToken && onSelectHunk);
  return <div ref={rootRef} role="group" aria-label="工作区变更块操作" data-workdir-hunk-rail
    className="pointer-events-none absolute inset-y-0 z-20" style={{ left, width: HUNK_RAIL_WIDTH }}>
    <div aria-hidden="true" data-workdir-hunk-rail-background className="absolute inset-0 border-x border-[#393b40] bg-[#1e1f22]" />
    {visibleItems.map(({ hunk, controlTop, rangeTop, rangeBottom }) => {
      const selected = selectedHunkIndex === hunk.index;
      const color = diffColors[hunkRailTone(hunk)];
      const label = hunk.index + 1;
      return <Fragment key={`${hunk.index}:${hunk.old_start}:${hunk.old_lines}:${hunk.new_start}:${hunk.new_lines}`}>
        <div aria-hidden="true" data-workdir-hunk-span={hunk.index}
          onClick={canSelect ? () => selectHunk(hunk) : undefined}
          className={`absolute left-1/2 z-10 w-[6px] -translate-x-1/2 rounded-[2px] border-x ${canSelect ? "pointer-events-auto cursor-pointer" : ""}`}
          style={{
            top: rangeTop,
            height: Math.max(1, rangeBottom - rangeTop),
            backgroundColor: selected ? "#264f78" : color.background,
            borderColor: selected ? "#6b9bfa" : color.border,
            opacity: selected ? 1 : 0.8,
          }} />
        <div role="group" aria-label={`变更块 ${label} 操作`} data-workdir-hunk={hunk.index}
          data-workdir-hunk-selected={selected || undefined}
          onFocus={event => focus(event, hunk)} onBlur={blur}
          className={`absolute inset-x-0 flex items-stretch justify-start rounded-[2px] shadow-[0_1px_3px_rgba(0,0,0,0.45)] ${selected ? "bg-[#04395e] ring-1 ring-inset ring-[#3794ff]" : "bg-[#25262a]"}`}
          style={{ top: controlTop, height: HUNK_RAIL_CONTROL_HEIGHT }}>
          {onStageHunk && <button type="button" className={buttonClass} aria-label={`暂存变更块 ${label}`} title={`暂存变更块 ${label}`}
            disabled={pending} onClick={() => void onStageHunk(hunk.index)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m12 4-4 4 4 4M7 4 3 8l4 4" /></svg>
          </button>}
          {onDiscardHunk && <button type="button" className={buttonClass} aria-label={`丢弃变更块 ${label}`} title={`丢弃变更块 ${label}`}
            disabled={pending} onClick={() => void onDiscardHunk(hunk.index)}>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>
          </button>}
        </div>
      </Fragment>;
    })}
  </div>;
}
