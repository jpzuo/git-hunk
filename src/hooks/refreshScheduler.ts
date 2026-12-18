/**
 * Coalesces refresh requests per domain (status, history, branches, ...).
 *
 * - `invalidate` marks domains dirty and schedules one flush on a microtask, so
 *   several callers in the same tick share a single loader call.
 * - A flush that is already running absorbs new invalidations: it re-runs only the
 *   domains invalidated while it was in flight, at most once per round.
 * - A loader failure keeps its domain dirty for the next invalidate/flush instead
 *   of retrying in a loop.
 *
 * Loaders own their own stale-response guards (request sequences / client checks).
 */
export type RefreshDomain = "status" | "history" | "branches" | "stashes" | "tags";

type Results<D extends string, R extends Record<D, () => Promise<unknown>>> = {
  [K in D]?: Awaited<ReturnType<R[K]>>;
};

export interface RefreshScheduler<D extends string, R extends Record<D, () => Promise<unknown>>> {
  /** Mark domains dirty; resolves once every pending round (including chained ones) finished. */
  invalidate: (...domains: D[]) => Promise<Results<D, R>>;
  /** Run pending domains now; resolves immediately when nothing is dirty. */
  flush: () => Promise<Results<D, R>>;
  /** Domains that are dirty or running right now. */
  pending: () => D[];
  /** True while a flush is in flight. */
  isRunning: () => boolean;
  /** Timestamp (ms) at which the last successful flush of the domain completed. */
  lastCompleted: (domain: D) => number;
}

export function createRefreshScheduler<D extends string, R extends Record<D, () => Promise<unknown>>>(
  loaders: R,
  options: { onError?: (domain: D, error: unknown) => void; onLoaded?: (domain: D) => void } = {},
): RefreshScheduler<D, R> {
  const dirty = new Set<D>();
  const completed = new Map<D, number>();
  let running: Promise<Results<D, R>> | null = null;
  let scheduled: Promise<Results<D, R>> | null = null;

  const runRound = async (): Promise<Results<D, R>> => {
    const round = [...dirty];
    dirty.clear();
    const results: Results<D, R> = {};
    let failed = false;
    await Promise.all(round.map(async domain => {
      try {
        results[domain] = (await loaders[domain]()) as Results<D, R>[typeof domain];
        completed.set(domain, Date.now());
        options.onLoaded?.(domain);
      } catch (error) {
        failed = true;
        dirty.add(domain);
        options.onError?.(domain, error);
      }
    }));
    // Domains invalidated while this round was running are picked up exactly once.
    if (!failed && dirty.size > 0) Object.assign(results, await runRound());
    return results;
  };

  const flush = (): Promise<Results<D, R>> => {
    if (running) return running;
    if (dirty.size === 0) return Promise.resolve({});
    running = runRound().finally(() => { running = null; });
    return running;
  };

  const invalidate = (...domains: D[]): Promise<Results<D, R>> => {
    for (const domain of domains) dirty.add(domain);
    // Join the in-flight flush, then make sure anything still dirty (e.g. marked in the
    // window between its last dirty check and completion) is flushed once.
    if (running) return running.then(results => (dirty.size ? flush().then(() => results) : results));
    if (!scheduled) {
      scheduled = Promise.resolve().then(() => { scheduled = null; return flush(); });
    }
    return scheduled;
  };

  return { invalidate, flush, pending: () => [...dirty], isRunning: () => running !== null, lastCompleted: domain => completed.get(domain) ?? 0 };
}

/** Dev-only per-domain request counters, exposed for manual verification in the WebView console. */
export function createRefreshCounters() {
  const counts: Record<string, number> = {};
  return {
    hit(domain: string) {
      counts[domain] = (counts[domain] ?? 0) + 1;
      if (import.meta.env.DEV) (window as unknown as { __GIT_HUNK_REFRESH_COUNTS__?: Record<string, number> }).__GIT_HUNK_REFRESH_COUNTS__ = counts;
    },
    snapshot: () => ({ ...counts }),
  };
}
