import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

/** Measure visible logical rows so wrapping and hunk headers also work with virtualization. */
export function useCodeRows(count: number, container: RefObject<HTMLDivElement | null>, identity: unknown, wrap: boolean) {
  const [measurements, setMeasurements] = useState<Map<number, number>>(() => new Map());
  const width = useRef(0);
  const previousIdentity = useRef(identity);
  const previousWrap = useRef(wrap);
  const reset = previousIdentity.current !== identity || previousWrap.current !== wrap;
  const offsets = useMemo(() => {
    const values = [0];
    for (let index = 0; index < count; index++) values.push(values[index] + (reset ? 20 : measurements.get(index) ?? 20));
    return values;
  }, [count, measurements, reset]);
  const indexAt = (top: number) => {
    let low = 0, high = count;
    while (low < high) { const middle = (low + high) >>> 1; if (offsets[middle + 1] <= top) low = middle + 1; else high = middle; }
    return Math.min(low, Math.max(0, count - 1));
  };
  useLayoutEffect(() => {
    if (!reset) return;
    previousIdentity.current = identity; previousWrap.current = wrap;
    setMeasurements(new Map());
  }, [identity, wrap, reset]);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => {
      if (!element.clientWidth) return;
      const resized = width.current !== element.clientWidth;
      width.current = element.clientWidth;
      // Only rendered (visible) rows carry data-code-row; measure them without
      // forcing layout of anything else.
      const rows = element.querySelectorAll<HTMLElement>("[data-code-row]");
      setMeasurements(previous => {
        const next = resized ? new Map<number, number>() : new Map(previous);
        let changed = resized && previous.size > 0;
        for (const row of rows.values()) {
          const height = row.getBoundingClientRect().height;
          const index = Number(row.dataset.codeRow);
          if (height > 0 && Math.abs((next.get(index) ?? 20) - height) > 0.5) { next.set(index, height); changed = true; }
        }
        if (!changed) return previous;
        return next;
      });
    };
    // Scroll only changes which rows are rendered; observe them through a
    // MutationObserver on the container instead of re-registering on every render.
    let attached: Element[] = [];
    const observeRows = () => {
      const current = element.querySelectorAll("[data-code-row]");
      if (current.length === attached.length && attached.every((row, i) => current[i] === row)) return;
      for (const row of attached) observer.unobserve(row);
      attached = [...current];
      for (const row of attached) observer.observe(row);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observeRows();
    const mutations = new MutationObserver(observeRows);
    mutations.observe(element, { childList: true, subtree: true });
    return () => { observer.disconnect(); mutations.disconnect(); };
  }, [container, identity, wrap]);
  return { offsets, indexAt, total: offsets[count] ?? 0 };
}
