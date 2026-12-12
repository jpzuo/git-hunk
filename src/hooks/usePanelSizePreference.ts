import { useCallback, useRef } from "react";

/** Keep the user's preference separate from temporary constraints imposed by the window. */
export function usePanelSizePreference(key: string, fallback: number, minimum: number, maximum = Infinity) {
  const size = useRef<number | null>(null);
  if (size.current === null) {
    let saved: unknown;
    try { saved = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { /* Use the default. */ }
    size.current = typeof saved === "number" && Number.isFinite(saved) && saved >= minimum && saved <= maximum ? saved : fallback;
  }
  const save = useCallback((value: number) => {
    if (!Number.isFinite(value) || value < minimum || value > maximum) return;
    size.current = value;
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Retain the preference in memory. */ }
  }, [key, minimum, maximum]);
  return { size, save };
}
