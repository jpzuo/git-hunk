import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Hunk } from "../types";
import { diffColors } from "../utils/diffAppearance";
import type { DiffDocumentRange, DiffGeometry } from "../utils/diffGeometry";
import {
  HUNK_RAIL_CONTROL_HEIGHT,
  HUNK_RAIL_WIDTH,
  hunkChangedRanges,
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
  onUnstageHunk?: (hunkIndex: number) => void | Promise<void>;
  onDiscardHunk?: (hunkIndex: number) => void | Promise<void>;
  onRestoreFocus?: () => void;
}

interface RailMarker {
  top: number;
  bottom: number;
}

interface RailItem extends ProjectedHunkRailRange {
  hunk: Hunk;
  markers: RailMarker[];
}

interface MeasuredHunkRange {
  side: "left" | "right";
  range: DiffDocumentRange;
  /** False for a zero-height insertion/deletion boundary. */
  changed: boolean;
}

interface HunkDocumentRanges {
  hunk: Hunk;
  ranges: MeasuredHunkRange[];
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

const buttonClass = "pointer-events-auto inline-flex h-[22px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-lg bg-transparent text-vsc-fg-muted transition-colors hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright focus-visible:z-10 focus-visible:outline focus-visible:outline-1 focus-visible:outline-vsc-accent disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-vsc-fg-muted";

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
        && next.rangeBottom === item.rangeBottom
        && next.markers.length === item.markers.length
        && next.markers.every((marker, markerIndex) =>
          marker.top === item.markers[markerIndex].top && marker.bottom === item.markers[markerIndex].bottom);
    });
}

function mergeIntervals(intervals: RailMarker[]): RailMarker[] {
  const sorted = [...intervals].sort((a, b) => a.top - b.top);
  const merged: RailMarker[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.top <= last.bottom) last.bottom = Math.max(last.bottom, interval.bottom);
    else merged.push({ ...interval });
  }
  return merged;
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
  onUnstageHunk,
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
      // Measure only lines that changed, excluding the hunk's context. Both
      // versions are measured once per document/layout revision.
      ranges = currentHunks.map(hunk => {
        const changed = hunkChangedRanges(hunk);
        const measured: MeasuredHunkRange[] = [];
        for (const [side, entries] of [["left", changed.old], ["right", changed.new]] as const) {
          for (const entry of entries) {
            const range = currentGeometry.measureRange(side, entry.startLine, entry.lineCount);
            if (range) measured.push({ side, range, changed: entry.lineCount > 0 });
          }
        }
        return { hunk, ranges: measured };
      });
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
        const sides = entry.ranges.map(({ side, range }) => ({
          range,
          documentOffset: side === "left" ? viewport.leftOffset : viewport.rightOffset,
        }));
        const projected = projectHunkRailSides(sides, viewport.viewportHeight);
        if (!projected) continue;
        const markers = mergeIntervals(entry.ranges.flatMap(({ side, range, changed }) => {
          if (!changed) return [];
          const visible = projectHunkRailSides([
            { range, documentOffset: side === "left" ? viewport.leftOffset : viewport.rightOffset },
          ], viewport.viewportHeight);
          return visible ? [{ top: visible.rangeTop, bottom: visible.rangeBottom }] : [];
        }));
        items.push({ hunk: entry.hunk, markers, ...projected });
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
  return <div ref={rootRef} role="group" aria-label="差异变更块操作" data-workdir-hunk-rail
    className="pointer-events-none absolute inset-y-0 z-20" style={{ left, width: HUNK_RAIL_WIDTH }}>
    <div aria-hidden="true" data-workdir-hunk-rail-background className="absolute inset-0 bg-vsc-inset" />
    {visibleItems.map(({ hunk, controlTop, markers }) => {
      const selected = selectedHunkIndex === hunk.index;
      const color = diffColors[hunkRailTone(hunk)];
      const label = hunk.index + 1;
      return <Fragment key={`${hunk.index}:${hunk.old_start}:${hunk.old_lines}:${hunk.new_start}:${hunk.new_lines}`}>
        {markers.map((marker, markerIndex) => <div key={markerIndex} aria-hidden="true" data-workdir-hunk-span={hunk.index}
            data-workdir-hunk-segment={markers.length > 1 ? markerIndex : undefined}
            onClick={canSelect ? () => selectHunk(hunk) : undefined}
            className={`absolute left-1/2 z-10 w-[6px] -translate-x-1/2 rounded-md border-x ${canSelect ? "pointer-events-auto cursor-pointer" : ""}`}
            style={{
              top: marker.top,
              height: Math.max(1, marker.bottom - marker.top),
              backgroundColor: selected ? "var(--color-vsc-selection)" : color.background,
              borderColor: selected ? "var(--color-vsc-fg-muted)" : color.border,
              opacity: selected ? 1 : 0.8,
            }} />)}
        <div role="group" aria-label={`变更块 ${label} 操作`} data-workdir-hunk={hunk.index}
          data-workdir-hunk-selected={selected || undefined}
          onFocus={event => focus(event, hunk)} onBlur={blur}
          className={`absolute inset-x-0 flex items-stretch justify-start rounded-lg shadow-vsc-tooltip ${selected ? "bg-vsc-selection ring-1 ring-inset ring-vsc-fg-bright/15" : "bg-vsc-inset"}`}
          style={{ top: controlTop, height: HUNK_RAIL_CONTROL_HEIGHT }}>
          {onStageHunk && <button type="button" className={buttonClass} aria-label={`暂存变更块 ${label}`} title={`暂存变更块 ${label}`}
            disabled={pending} onClick={() => void onStageHunk(hunk.index)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m12 4-4 4 4 4M7 4 3 8l4 4" /></svg>
          </button>}
          {onUnstageHunk && <button type="button" className={buttonClass} aria-label={`取消暂存变更块 ${label}`} title={`取消暂存变更块 ${label}`}
            disabled={pending} onClick={() => void onUnstageHunk(hunk.index)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 4 4-4 4m5-8 4 4-4 4" /></svg>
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
