/**
 * Syntax tokenization runs off the UI thread; unavailable workers degrade to plain text.
 * Tokens carry both light and dark colors, so one request (lang + content) serves
 * either theme and no theme is part of the in-flight or worker cache key.
 */
import { MAX_HIGHLIGHT_CHARS } from "./highlight/languages";
import type { LineTokens } from "./highlight/engine";
export { detectLanguage, isKnownLanguage } from "./highlight/languages";
export type { Token, LineTokens } from "./highlight/engine";

let worker: Worker | null = null;
let failed = false;
let sequence = 0;
const pending = new Map<
  number,
  {
    resolve: (tokens: LineTokens[] | null) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const inFlight = new Map<string, Promise<LineTokens[] | null>>();
function getWorker(): Worker | null {
  if (failed || typeof Worker === "undefined") return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./highlight/worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<{ id: number; tokens: LineTokens[] | null }>,
    ) => {
      const request = pending.get(event.data.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(event.data.id);
      request.resolve(event.data.tokens);
    };
    worker.onerror = () => {
      failed = true;
      worker?.terminate();
      worker = null;
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.resolve(null);
      }
      pending.clear();
    };
    return worker;
  } catch {
    failed = true;
    return null;
  }
}

export async function highlightLines(
  content: string,
  lang: string | null,
): Promise<LineTokens[] | null> {
  if (!lang || content.length > MAX_HIGHLIGHT_CHARS) return null;
  const key = JSON.stringify([lang, content]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const target = getWorker();
  if (!target) return null;
  const id = ++sequence;
  const promise = new Promise<LineTokens[] | null>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(null);
    }, 10_000);
    pending.set(id, { resolve, timer });
    target.postMessage({ id, content, lang });
  });
  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}
