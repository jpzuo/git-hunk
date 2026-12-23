import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HighlightRequestMessage, HighlightResponse } from "./highlight/protocol";
import type { LineTokens } from "./highlight/engine";

const token = (content: string): LineTokens => [{ content, color: "#d4d4d4" }];

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<HighlightResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  messages: HighlightRequestMessage[] = [];
  terminated = false;

  constructor(_url: URL | string, _options?: WorkerOptions) {
    FakeWorker.instances.push(this);
  }

  postMessage(message: HighlightRequestMessage) {
    this.messages.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  emit(response: HighlightResponse) {
    this.onmessage?.({ data: response } as MessageEvent<HighlightResponse>);
  }

  crash() {
    this.onerror?.({} as ErrorEvent);
  }
}

const originalWorker = globalThis.Worker;

beforeEach(() => {
  FakeWorker.instances = [];
  vi.resetModules();
  (globalThis as unknown as { Worker: typeof Worker }).Worker = FakeWorker as unknown as typeof Worker;
});

afterEach(() => {
  (globalThis as unknown as { Worker: typeof Worker }).Worker = originalWorker;
  vi.resetModules();
});

function lastMessage(worker: FakeWorker, type: HighlightRequestMessage["type"]) {
  const message = [...worker.messages].reverse().find((item) => item.type === type);
  if (!message) throw new Error(`missing ${type}`);
  return message;
}

describe("syntax worker client", () => {
  it("opens lazily and returns only the requested range", async () => {
    const { openSyntaxSession } = await import("./highlighter");
    const session = openSyntaxSession("typescript", "const a = 1;");
    expect(FakeWorker.instances).toHaveLength(0);

    const pending = session.requestRange(0, 2);
    const worker = FakeWorker.instances[0]!;
    expect(worker.messages.map((message) => message.type)).toEqual(["open", "request"]);
    const request = lastMessage(worker, "request");
    if (request.type !== "request") throw new Error("expected request");
    expect(request).toMatchObject({ sessionId: "syntax-1", revision: 1, fromLine: 0, toLine: 2 });
    const tokens = [token("a"), token("b"), token("c")];
    worker.emit({
      type: "tokens",
      sessionId: request.sessionId,
      revision: 1,
      requestId: request.requestId,
      fromLine: 0,
      tokens,
    });
    await expect(pending).resolves.toEqual(tokens);

    session.close();
    expect(worker.messages[worker.messages.length - 1]?.type).toBe("close");
  });

  it("resolves a superseded viewport request as plain and ignores its late response", async () => {
    const { openSyntaxSession } = await import("./highlighter");
    const session = openSyntaxSession("typescript", "long document");
    const stale = session.requestRange(0, 100);
    const fresh = session.requestRange(0, 10);
    await expect(stale).resolves.toBeNull();
    const worker = FakeWorker.instances[0]!;
    const requests = worker.messages.filter((message) => message.type === "request");
    expect(requests).toHaveLength(2);
    const [oldRequest, newRequest] = requests;
    if (oldRequest.type !== "request" || newRequest.type !== "request") throw new Error("expected requests");

    worker.emit({
      type: "tokens", sessionId: newRequest.sessionId, revision: 1,
      requestId: oldRequest.requestId, fromLine: 0, tokens: [token("stale")],
    });
    const notYet = await Promise.race([
      fresh.then(() => "resolved"),
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 0)),
    ]);
    expect(notYet).toBe("pending");

    const expected = [token("fresh")];
    worker.emit({
      type: "tokens", sessionId: newRequest.sessionId, revision: 1,
      requestId: newRequest.requestId, fromLine: 0, tokens: expected,
    });
    await expect(fresh).resolves.toEqual(expected);
    session.close();
  });

  it("invalidates pending work on update and rejects old-revision responses", async () => {
    const { openSyntaxSession } = await import("./highlighter");
    const session = openSyntaxSession("typescript", "old");
    const oldPending = session.requestRange(0, 1);
    const worker = FakeWorker.instances[0]!;
    const oldRequest = lastMessage(worker, "request");
    if (oldRequest.type !== "request") throw new Error("expected request");

    session.update("new content");
    await expect(oldPending).resolves.toBeNull();
    const update = lastMessage(worker, "update");
    expect(update).toMatchObject({ type: "update", revision: 2, content: "new content" });
    const fresh = session.requestRange(0, 0);
    const newRequest = lastMessage(worker, "request");
    if (newRequest.type !== "request") throw new Error("expected request");
    expect(newRequest.revision).toBe(2);

    worker.emit({
      type: "tokens", sessionId: oldRequest.sessionId, revision: 1,
      requestId: oldRequest.requestId, fromLine: 0, tokens: [token("old")],
    });
    worker.emit({
      type: "tokens", sessionId: oldRequest.sessionId, revision: 1,
      requestId: newRequest.requestId, fromLine: 0, tokens: [token("wrong revision")],
    });
    expect(await Promise.race([
      fresh.then(() => "resolved"),
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 0)),
    ])).toBe("pending");
    const expected = [token("new")];
    worker.emit({
      type: "tokens", sessionId: newRequest.sessionId, revision: 2,
      requestId: newRequest.requestId, fromLine: 0, tokens: expected,
    });
    await expect(fresh).resolves.toEqual(expected);
  });

  it("falls back immediately after Worker failure and cancels pending requests", async () => {
    const { openSyntaxSession } = await import("./highlighter");
    const session = openSyntaxSession("typescript", "content");
    const pending = session.requestRange(0, 10);
    const worker = FakeWorker.instances[0]!;
    worker.crash();
    await expect(pending).resolves.toBeNull();
    await expect(session.requestRange(0, 1)).resolves.toBeNull();
    expect(FakeWorker.instances).toHaveLength(1);
    session.close();
  });

  it("returns plain text without creating a Worker for unknown languages or invalid ranges", async () => {
    const { openSyntaxSession } = await import("./highlighter");
    await expect(openSyntaxSession(null, "x").requestRange(0, 1)).resolves.toBeNull();
    const session = openSyntaxSession("typescript", "x");
    await expect(session.requestRange(Number.NaN, 1)).resolves.toBeNull();
    expect(FakeWorker.instances).toHaveLength(0);
  });
});
