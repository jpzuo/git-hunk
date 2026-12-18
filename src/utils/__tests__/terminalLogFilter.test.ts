import { describe, expect, it } from "vitest";
import { filterTerminalNoiseLines } from "../terminalLogFilter";
import type { ScriptLogLine } from "../../types";

function line(id: number, text: string, stream: ScriptLogLine["stream"] = "stdout"): ScriptLogLine {
  return { id, text, stream };
}

describe("filterTerminalNoiseLines", () => {
  it("resumes from a previous warning-block state so appended lines can be filtered incrementally", () => {
    const head = [line(1, "WARNING: Sass @import rules are deprecated"), line(2, "  ╷")];
    const first = filterTerminalNoiseLines(head);
    expect(first.hiddenCount).toBe(2);
    expect(first.inWarningBlock).toBe(true);

    const tail = [line(3, "1 │ @import 'vars';"), line(4, "done"), line(5, "[info] rebuilt")];
    const resumed = filterTerminalNoiseLines(tail, { inWarningBlock: first.inWarningBlock });
    const whole = filterTerminalNoiseLines([...head, ...tail]);
    expect(resumed.lines.map(l => l.id)).toEqual(whole.lines.map(l => l.id));
    expect(first.hiddenCount + resumed.hiddenCount).toBe(whole.hiddenCount);
  });

  it("uses the cached plain text instead of re-stripping ANSI escapes", () => {
    const spy = { plain: "\x1b[31mred\x1b[0m" };
    const cached = [{ id: 1, stream: "stdout" as const, text: spy.plain, plain: "ERROR: boom" }];
    expect(filterTerminalNoiseLines(cached).lines).toHaveLength(1);
  });

  it("filters warnings, Sass continuation blocks, and info noise while keeping errors and URLs", () => {
    const input: ScriptLogLine[] = [
      line(1, "> pnpm run dev", "system"),
      line(2, "npm warn deprecated pkg@1.0.0: old"),
      line(3, "WARNING: Sass @import rules are deprecated"),
      line(4, "  ╷"),
      line(5, "1 │ @import 'vars';"),
      line(6, "  ╵"),
      line(7, "[info] building modules..."),
      line(8, "  ➜  Local: http://localhost:8889/"),
      line(9, "ERROR: TS2304: Cannot find name 'foo'", "stderr"),
    ];

    const out = filterTerminalNoiseLines(input);
    expect(out.hiddenCount).toBe(7);
    expect(out.lines.map((l) => l.text)).toEqual([
      "  ➜  Local: http://localhost:8889/",
      "ERROR: TS2304: Cannot find name 'foo'",
    ]);
  });
});
