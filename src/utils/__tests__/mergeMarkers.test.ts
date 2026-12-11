import { describe, expect, it } from "vitest";
import { cleanMergeAncestor, parseMergeMarkers, stripMergeMarkerLines } from "../mergeMarkers";
import { containsConflictMarker } from "../conflictResolution";
import { buildMergeModel, chooseMergeChange, createMergeSession, restoreMergeSession } from "../mergeModel";

const wrap = (current: string, incoming: string, base?: string, width = 7) =>
  "<".repeat(width) + " HEAD\n" + current + (base === undefined ? "" : "|".repeat(width) + " base\n" + base) +
  "=".repeat(width) + "\n" + incoming + ">".repeat(width) + " Temporary merge branch 2\n";

describe("merge marker recovery", () => {
  it("parses whole blocks with diff3 ancestry and custom marker sizes", () => {
    for (const width of [7, 8, 12]) {
      const marker = wrap("local\n", "remote\n", "ancestor\n", width);
      const text = "before\n" + marker + "after\n";
      expect(parseMergeMarkers(text)).toEqual([{ from: 7, to: 7 + marker.length, current: "local\n", incoming: "remote\n", base: "ancestor\n" }]);
      expect(containsConflictMarker(marker)).toBe(true);
      const model = buildMergeModel("before\nancestor\nafter\n", "before\nlocal\nafter\n", "before\nremote\nafter\n", text);
      const session = createMergeSession(model, text);
      expect(session.text).toBe("before\nancestor\nafter\n");
      expect(session.choices).toEqual(["pending"]);
    }
  });
  it("does not let nested end markers close an outer diff3 block", () => {
    const ancestor = "{\n" + wrap("old left\n", "old right\n", undefined, 8) + "}\n";
    const outer = wrap("{\nlocal\n}\n", "{\nremote\n}\n", ancestor);
    const parsed = parseMergeMarkers(outer);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].base).toBe(ancestor);
    const model = buildMergeModel(ancestor, "{\nlocal\n}\n", "{\nremote\n}\n", outer);
    expect(model.base).toBe("{\n}\n");
    const session = createMergeSession(model, outer);
    expect(session.text).toBe("{\n}\n");
    expect(containsConflictMarker(session.text)).toBe(false);
    expect(containsConflictMarker(chooseMergeChange(model, session, 0, "ours").text)).toBe(false);
  });
  it("cleans same-width nested ancestry and keeps shared context", () => {
    const inner = wrap("left\n", "right\n");
    const outer = wrap("start\n" + inner + "end\n", "start\nother\nend\n");
    expect(parseMergeMarkers(outer)).toHaveLength(1);
    expect(cleanMergeAncestor(outer)).toBe("start\nend\n");
  });
  it("recovers cached sessions with orphaned markers without dropping body edits", () => {
    const model = buildMergeModel("before\nbase\nafter\n", "before\nlocal\nafter\n", "before\nremote\nafter\n");
    const content = "before edited\nmanual edit\n========\nremote edit\n>>>>>>>> Temporary merge branch 2\nafter edited\n";
    const from = content.indexOf("manual"), to = content.indexOf("after edited");
    const recovered = restoreMergeSession(model, { content, mergeSession: { text: content, choices: ["manual"], ranges: [{ from, to }] } }, null);
    expect(recovered.text).toBe("before edited\nmanual edit\nremote edit\nafter edited\n");
    expect(recovered.choices).toEqual(["pending"]);
    expect(containsConflictMarker(recovered.text)).toBe(false);
    expect(recovered.ranges[0].to).toBeLessThanOrEqual(recovered.text.length);
  });
  it("preserves clean drafts and marker-like strings inside code", () => {
    const text = "const a = '<<<<<<< HEAD';\nconst b = '=======';\nconst c = '>>>>>>> topic';\n";
    expect(stripMergeMarkerLines(text)).toBe(text);
    expect(containsConflictMarker(text)).toBe(false);
    expect(cleanMergeAncestor(text)).toBe(text);
    const model = buildMergeModel("base\n", "local\n", "remote\n");
    const saved = createMergeSession(model, "custom\n");
    expect(restoreMergeSession(model, { content: saved.text, mergeSession: saved }, null)).toBe(saved);
  });
});
