import { describe, expect, it, vi } from "vitest";
import { appendTerminalOutput, emptyTerminalOutput } from "../../hooks/useTerminals";
import { consumeTerminalOutput } from "../terminalOutput";

describe("appendTerminalOutput", () => {
  it("appends without touching earlier chunks and merges small tail chunks", () => {
    let record = appendTerminalOutput(emptyTerminalOutput(), "a".repeat(5000));
    const first = record.chunks[0];
    record = appendTerminalOutput(record, "b");
    record = appendTerminalOutput(record, "c");
    expect(record.chunks[0]).toBe(first);
    expect(record.chunks).toEqual([first, "bc"]);
    expect(record.outputLength).toBe(5002);
    expect(record.outputVersion).toBe(3);
  });

  it("drops whole leading chunks at the cap and counts them", () => {
    let record = emptyTerminalOutput();
    for (let i = 0; i < 3; i++) record = appendTerminalOutput(record, String(i).repeat(200_000));
    // The cap applies on append: the third chunk already evicts the first one.
    expect(record.outputLength).toBe(400_000);
    expect(record.chunks.map(chunk => chunk[0])).toEqual(["1", "2"]);
    record = appendTerminalOutput(record, "x");
    expect(record.outputLength).toBe(400_001);
    expect(record.chunks.map(chunk => chunk[0])).toEqual(["1", "2", "x"]);
    expect(record.trimmedChunks).toBe(1);
  });

  it("ignores empty data", () => {
    const record = emptyTerminalOutput();
    expect(appendTerminalOutput(record, "")).toBe(record);
  });
});

describe("consumeTerminalOutput", () => {
  it("writes only new output on subsequent calls", () => {
    const write = vi.fn();
    const reset = vi.fn();
    let record = appendTerminalOutput(emptyTerminalOutput(), "hello");
    let consumed = consumeTerminalOutput(record, null, write, reset);
    expect(write.mock.calls).toEqual([["hello"]]);
    record = appendTerminalOutput(record, " world");
    consumed = consumeTerminalOutput(record, consumed, write, reset);
    expect(write.mock.calls).toEqual([["hello"], [" world"]]);
    record = appendTerminalOutput(record, "!");
    consumeTerminalOutput(record, consumed, write, reset);
    expect(write.mock.calls).toEqual([["hello"], [" world"], ["!"]]);
    expect(reset).not.toHaveBeenCalled();
  });

  it("does not write anything when nothing changed", () => {
    const write = vi.fn();
    const record = appendTerminalOutput(emptyTerminalOutput(), "abc");
    const consumed = consumeTerminalOutput(record, null, write, () => {});
    consumeTerminalOutput(record, consumed, write, () => {});
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("resets and rewrites when the consumed position was trimmed away", () => {
    const write = vi.fn();
    const reset = vi.fn();
    let record = appendTerminalOutput(emptyTerminalOutput(), "a".repeat(300_000));
    const consumed = consumeTerminalOutput(record, null, write, reset);
    record = appendTerminalOutput(record, "b".repeat(300_000));
    consumeTerminalOutput(record, consumed, write, reset);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(write.mock.calls).toEqual([["a".repeat(300_000)], ["b".repeat(300_000)]]);
    expect(record.outputLength).toBe(300_000);
  });

  it("handles an empty record", () => {
    const write = vi.fn();
    const consumed = consumeTerminalOutput(emptyTerminalOutput(), null, write, () => {});
    expect(write).not.toHaveBeenCalled();
    expect(consumed).toEqual({ chunkIndex: -1, offset: 0, trimmed: 0 });
  });
});
