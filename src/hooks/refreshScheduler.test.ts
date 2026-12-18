import { describe, expect, it, vi } from "vitest";
import { createRefreshScheduler } from "./refreshScheduler";

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe("createRefreshScheduler", () => {
  it("coalesces same-tick invalidations into one loader call", async () => {
    const status = vi.fn(async () => "st");
    const history = vi.fn(async () => 1);
    const scheduler = createRefreshScheduler({ status, history });
    const a = scheduler.invalidate("status");
    const b = scheduler.invalidate("status", "history");
    const [ra, rb] = await Promise.all([a, b]);
    expect(status).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledTimes(1);
    expect(ra).toEqual({ status: "st", history: 1 });
    expect(rb).toEqual(ra);
  });

  it("re-runs a domain invalidated during an in-flight flush exactly once", async () => {
    let finish!: (value: string) => void;
    const status = vi.fn()
      .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }))
      .mockResolvedValue("second");
    const scheduler = createRefreshScheduler({ status });
    const first = scheduler.invalidate("status");
    await tick();
    const second = scheduler.invalidate("status");
    finish("first");
    // Both callers resolve only after the follow-up round that covered the late invalidation.
    expect(await first).toEqual({ status: "second" });
    expect(await second).toEqual({ status: "second" });
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed domain dirty and does not retry until the next invalidate", async () => {
    const onError = vi.fn();
    const status = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue("ok");
    const scheduler = createRefreshScheduler({ status }, { onError });
    await scheduler.invalidate("status");
    expect(status).toHaveBeenCalledTimes(1);
    expect(scheduler.pending()).toEqual(["status"]);
    await scheduler.flush();
    expect(status).toHaveBeenCalledTimes(2);
    expect(scheduler.pending()).toEqual([]);
  });

  it("flush resolves immediately when nothing is dirty", async () => {
    const status = vi.fn();
    const scheduler = createRefreshScheduler({ status });
    expect(await scheduler.flush()).toEqual({});
    expect(status).not.toHaveBeenCalled();
  });
});
