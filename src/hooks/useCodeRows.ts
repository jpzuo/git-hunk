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
      const rows = [...element.querySelectorAll<HTMLElement>("[data-code-row]")];
      setMeasurements(previous => {
        const next = resized ? new Map<number, number>() : new Map(previous);
        let changed = resized && previous.size > 0;
        for (const row of rows) {
          const height = row.getBoundingClientRect().height;
          const index = Number(row.dataset.codeRow);
          if (height > 0 && Math.abs((next.get(index) ?? 20) - height) > 0.5) { next.set(index, height); changed = true; }
        }
        if (!changed) return previous;
        return next;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.querySelectorAll("[data-code-row]").forEach(row => observer.observe(row));
    return () => observer.disconnect();
  });
  return { offsets, indexAt, total: offsets[count] ?? 0 };
}
