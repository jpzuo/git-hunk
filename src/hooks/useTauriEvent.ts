import { useEffect, useRef } from "react";
import { listen, type Event } from "@tauri-apps/api/event";

/** Keeps the callback current without resubscribing on every render. */
export function useTauriEvent<T>(
  name: string,
  handler: (event: Event<T>) => void,
) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    void listen<T>(name, (event) => {
      if (!disposed) latest.current(event);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else release = unlisten;
      })
      .catch(() => {
        /* The browser preview has no desktop event service. */
      });
    return () => {
      disposed = true;
      release?.();
    };
  }, [name]);
}
