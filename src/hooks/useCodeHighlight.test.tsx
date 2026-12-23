// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LineTokens } from "../highlighter";

const mocked = vi.hoisted(() => {
  const sessions: Array<{
    content: string;
    lang: string;
    closed: boolean;
    requests: Array<{ from: number; to: number; resolve: (tokens: LineTokens[] | null) => void }>;
    requestRange: (from: number, to: number) => Promise<LineTokens[] | null>;
    update: (content: string) => void;
    close: () => void;
  }> = [];
  return {
    sessions,
    open: vi.fn((lang: string, content: string) => {
      const session = {
        content,
        lang,
        closed: false,
        requests: [] as Array<{ from: number; to: number; resolve: (tokens: LineTokens[] | null) => void }>,
        requestRange: vi.fn((from: number, to: number) => new Promise<LineTokens[] | null>((resolve) => {
          session.requests.push({ from, to, resolve });
        })),
        update: vi.fn(),
        close: vi.fn(() => { session.closed = true; }),
      };
      mocked.sessions.push(session);
      return session;
    }),
  };
});

vi.mock("../highlighter", () => ({
  detectLanguage: (path: string) => (path.endsWith(".ts") ? "typescript" : null),
  openSyntaxSession: mocked.open,
}));

import { useCodeHighlight } from "./useCodeHighlight";

const line = (text: string): LineTokens => [{ content: text, color: "#569cd6" }];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocked.sessions.length = 0;
  mocked.open.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("requests only the current window, ignores stale replies, and clears tokens on document change", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let result!: ReturnType<typeof useCodeHighlight>;
  function Probe({ content, path, from, to }: { content: string; path: string; from: number; to: number }) {
    result = useCodeHighlight(content, path, from, to);
    return null;
  }
  try {
    await act(async () => root.render(<Probe content="first" path="a.ts" from={0} to={5} />));
    expect(mocked.sessions).toHaveLength(1);
    expect(result.pending).toBe(true);
    await act(async () => { vi.advanceTimersByTime(40); });
    expect(mocked.sessions[0].requests).toHaveLength(1);
    expect(mocked.sessions[0].requests[0]).toMatchObject({ from: 0, to: 5 });

    const firstReply = Array.from({ length: 6 }, (_, index) => line(`first-${index}`));
    await act(async () => {
      mocked.sessions[0].requests[0].resolve(firstReply);
      await Promise.resolve();
    });
    expect(result.pending).toBe(false);
    expect(result.tokens.get(3)).toEqual(firstReply[3]);

    // Scroll while the previous visible window is still unresolved: its late
    // reply must not replace the newer request's result.
    await act(async () => root.render(<Probe content="first" path="a.ts" from={10} to={12} />));
    await act(async () => { vi.advanceTimersByTime(40); });
    expect(mocked.sessions[0].requests).toHaveLength(2);
    await act(async () => root.render(<Probe content="first" path="a.ts" from={20} to={22} />));
    await act(async () => { vi.advanceTimersByTime(40); });
    expect(mocked.sessions[0].requests).toHaveLength(3);
    const latestReply = Array.from({ length: 3 }, (_, index) => line(`latest-${index}`));
    await act(async () => {
      mocked.sessions[0].requests[1].resolve(Array.from({ length: 3 }, (_, index) => line(`stale-${index}`)));
      await Promise.resolve();
    });
    expect(result.tokens.get(10)).toBeUndefined();
    await act(async () => {
      mocked.sessions[0].requests[2].resolve(latestReply);
      await Promise.resolve();
    });
    expect(result.tokens.get(20)).toEqual(latestReply[0]);
    expect(result.tokens.get(10)).toBeUndefined();

    await act(async () => root.render(<Probe content="second" path="a.ts" from={20} to={22} />));
    expect(mocked.sessions[0].closed).toBe(true);
    expect(result.tokens.size).toBe(0);
    expect(result.pending).toBe(true);
    expect(mocked.sessions).toHaveLength(2);
    expect(mocked.open).toHaveBeenLastCalledWith("typescript", "second");
  } finally {
    await act(async () => root.unmount());
  }
  expect(mocked.sessions[1].closed).toBe(true);
});
