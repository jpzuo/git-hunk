/**
 * UI-side client for incremental syntax highlighting.
 *
 * Only viewport-sized line ranges cross the Worker boundary after a document
 * is opened or edited. The Worker owns TextMate grammar state and checkpoints,
 * so asking for line 10,000 never requires shipping all of the file's tokens
 * back to the UI thread. Each token carries both colors for CSS-only theme changes.
 */
import type { HighlightRequestMessage, HighlightResponse } from "./highlight/protocol";
import type { LineTokens } from "./highlight/engine";
export { detectLanguage, isKnownLanguage } from "./highlight/languages";
export type { Token, LineTokens } from "./highlight/engine";

/** Zero-based, inclusive line range. */
export interface SyntaxSession {
  /** Resolves with tokens aligned to `[fromLine, toLine]`, or `null` when plain text should be used. */
  requestRange(fromLine: number, toLine: number): Promise<LineTokens[] | null>;
  /** Replace the document after an edit and invalidate all earlier tokens/requests. */
  update(content: string): void;
  /** Cancel pending work and release Worker-side parser state. */
  close(): void;
}

interface PendingRequest {
  requestId: number;
  revision: number;
  resolve: (tokens: LineTokens[] | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 20_000;
let worker: Worker | null = null;
let failed = false;
let nextSessionId = 0;
let nextRequestId = 0;
const sessions = new Map<string, SyntaxSessionImpl>();

function getWorker(): Worker | null {
  if (failed || typeof Worker === "undefined") return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./highlight/worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<HighlightResponse>) => {
      sessions.get(event.data.sessionId)?.accept(event.data);
    };
    worker.onerror = () => {
      failed = true;
      const previous = worker;
      worker = null;
      previous?.terminate();
      for (const session of sessions.values()) session.workerFailed();
    };
    return worker;
  } catch {
    failed = true;
    return null;
  }
}

class SyntaxSessionImpl implements SyntaxSession {
  private readonly sessionId = `syntax-${++nextSessionId}`;
  private revision = 1;
  private opened = false;
  private closed = false;
  private pending: PendingRequest | null = null;

  constructor(private readonly lang: string, private content: string) {
    sessions.set(this.sessionId, this);
  }

  requestRange(fromLine: number, toLine: number): Promise<LineTokens[] | null> {
    if (this.closed || !this.lang || !Number.isFinite(fromLine) || !Number.isFinite(toLine)) {
      return Promise.resolve(null);
    }
    const from = Math.max(0, Math.floor(fromLine));
    const to = Math.max(from, Math.floor(toLine));
    this.rejectPending();
    const target = getWorker();
    if (!target) return Promise.resolve(null);
    const requestId = ++nextRequestId;
    const message: HighlightRequestMessage = {
      type: "request",
      sessionId: this.sessionId,
      revision: this.revision,
      requestId,
      fromLine: from,
      toLine: to,
    };
    try {
      if (!this.opened) {
        target.postMessage({
          type: "open",
          sessionId: this.sessionId,
          revision: this.revision,
          lang: this.lang,
          content: this.content,
        } satisfies HighlightRequestMessage);
        this.opened = true;
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (this.pending?.requestId !== requestId) return;
          this.pending = null;
          try {
            target.postMessage({
              type: "cancel",
              sessionId: this.sessionId,
              requestId,
            } satisfies HighlightRequestMessage);
          } catch {
            /* The timeout still resolves as plain text. */
          }
          resolve(null);
        }, REQUEST_TIMEOUT_MS);
        this.pending = { requestId, revision: this.revision, resolve, timer };
        try {
          target.postMessage(message);
        } catch {
          clearTimeout(timer);
          this.pending = null;
          resolve(null);
        }
      });
    } catch {
      return Promise.resolve(null);
    }
  }

  accept(response: HighlightResponse) {
    const pending = this.pending;
    if (!pending || pending.requestId !== response.requestId || pending.revision !== response.revision) {
      return;
    }
    clearTimeout(pending.timer);
    this.pending = null;
    pending.resolve(response.tokens);
  }

  update(content: string) {
    if (this.closed) return;
    this.content = content;
    this.revision++;
    this.rejectPending();
    if (!this.opened) return;
    try {
      worker?.postMessage({
        type: "update",
        sessionId: this.sessionId,
        revision: this.revision,
        lang: this.lang,
        content,
      } satisfies HighlightRequestMessage);
    } catch {
      this.workerFailed();
    }
  }

  workerFailed() {
    this.rejectPending();
    this.opened = false;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending();
    sessions.delete(this.sessionId);
    if (this.opened) {
      worker?.postMessage({ type: "close", sessionId: this.sessionId } satisfies HighlightRequestMessage);
    }
  }

  private rejectPending() {
    if (!this.pending) return;
    const pending = this.pending;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve(null);
  }
}

/**
 * Start a parser session for one document revision. Creation is lazy: content
 * is posted to the Worker only when the view first asks for a line range.
 */
export function openSyntaxSession(lang: string | null, content: string): SyntaxSession {
  if (!lang) {
    return {
      requestRange: () => Promise.resolve(null),
      update: () => {},
      close: () => {},
    };
  }
  return new SyntaxSessionImpl(lang, content);
}
