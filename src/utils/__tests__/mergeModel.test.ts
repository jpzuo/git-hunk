import { describe, expect, it } from "vitest";
import { buildMergeModel, chooseMergeChange, createMergeSession, editMergeSession, mergeBoth, restoreMergeSession } from "../mergeModel";

describe("three-way merge result", () => {
  const base = "{\na = 0\nunchanged\nb = 0\n}\n";
  const ours = "{\na = 1\nunchanged\nb = 0\n}\n";
  const theirs = "{\na = 2\nunchanged\nb = 3\n}\n";
  const disk = "{\n<<<<<<< HEAD\na = 1\n=======\na = 2\n>>>>>>> topic\nunchanged\nb = 3\n}\n";

  it("keeps unchanged braces outside conflict ranges and retains automatic merges", () => {
    const model = buildMergeModel(base, ours, theirs);
    expect(model.changes.map(change => change.conflict)).toEqual([true, false]);
    expect(model.changes[0].base).toEqual({ from: 1, to: 2 });
    const session = createMergeSession(model, disk);
    expect(session.text).toBe("{\na = 0\nunchanged\nb = 3\n}\n");
    expect(session.choices).toEqual(["pending", "theirs"]);
    expect(chooseMergeChange(model, session, 0, "ours").text).toBe("{\na = 1\nunchanged\nb = 3\n}\n");
  });

  it("distinguishes non-overlapping edits from conflicts and applies each once", () => {
    const model = buildMergeModel("a\nkeep\nb\n", "A\nkeep\nb\n", "a\nkeep\nB\n");
    expect(model.changes.every(change => !change.conflict)).toBe(true);
    const initial = createMergeSession(model);
    const left = chooseMergeChange(model, initial, 0, "ours");
    const both = chooseMergeChange(model, left, 1, "theirs");
    expect(both.text).toBe("A\nkeep\nB\n");
    expect(chooseMergeChange(model, both, 0, "ours").text).toBe(both.text);
    expect(chooseMergeChange(model, both, 0, "pending").text).toBe("a\nkeep\nB\n");
  });

  it("accepts both sides without duplicating their common context", () => {
    const model = buildMergeModel("head\nold\ntail\n", "head\nlocal\ntail\n", "head\nremote\ntail\n");
    const result = chooseMergeChange(model, createMergeSession(model), 0, "both");
    expect(result.text).toBe("head\nlocal\nremote\ntail\n");
    expect(mergeBoth({ ...model.changes[0], oursText: "left", theirsText: "right" })).toBe("left\nright");
  });

  it("does not count a partial manual edit as a resolved conflict", () => {
    const model = buildMergeModel(base, ours, theirs), initial = createMergeSession(model, disk);
    const offset = initial.text.indexOf("a = 0") + 4;
    const text = initial.text.slice(0, offset) + "9" + initial.text.slice(offset + 1);
    const edited = editMergeSession(initial, text, [{ from: offset, to: offset + 1, insert: "9" }]);
    expect(edited.choices[0]).toBe("edited");
    const marked = chooseMergeChange(model, edited, 0, "manual");
    expect(marked.text).toBe(text);
    expect(marked.choices[0]).toBe("manual");
    expect(restoreMergeSession(model, { content: text, mergeSession: edited }, disk)).toEqual(edited);
  });

  it("keeps deletion and empty insertion ranges addressable", () => {
    const model = buildMergeModel("before\nold\nafter\n", "before\nafter\n", "before\nnew\nafter\n");
    const deleted = chooseMergeChange(model, createMergeSession(model), 0, "ours");
    expect(deleted.text).toBe("before\nafter\n");
    expect(deleted.ranges[0].from).toBe(deleted.ranges[0].to);
    expect(chooseMergeChange(model, deleted, 0, "theirs").text).toBe("before\nnew\nafter\n");
  });

  it("preserves an adjacent change when resolving a different block", () => {
    const model = buildMergeModel("a\nb\n", "A\nb\n", "a\nB\n");
    const session = createMergeSession(model, "A\nB\n");
    expect(chooseMergeChange(model, session, 0, "base").text).toBe("a\nB\n");
  });
});


describe("conflict classification uses three-way edits rather than marker extent", () => {
  const original = "header\ndoc\nsignature\nbody\nsignal\nreturn base\nend\n";
  const local = "header\ndoc\nsignature\nbody\nsignal\nreturn local\nend\n";
  const incoming = "header\ndoc\n@param customErrorHandler\nsignature extended\nbody\nheaders: customErrorHandler\nsignal\nreturn remote\nend\n";
  const disk = "<<<<<<< HEAD\n" + local + "=======\n" + incoming + ">>>>>>> topic\n";
  it("does not promote single-sided additions inside a broad marker to conflicts", () => {
    const model = buildMergeModel(original, local, incoming, disk);
    expect(model.changes.filter(change => change.conflict)).toHaveLength(1);
    const simple = model.changes.filter(change => !change.conflict);
    expect(simple.length).toBeGreaterThan(0);
    expect(simple.every(change => !change.oursChanged && change.theirsChanged)).toBe(true);
    const session = createMergeSession(model, disk);
    expect(session.text).toContain("@param customErrorHandler");
    expect(session.text).toContain("signature extended");
    expect(session.text).toContain("headers: customErrorHandler");
    expect(model.changes.filter(change => session.choices[change.index] === "pending").every(change => change.conflict)).toBe(true);
  });
  it("automatically accepts unilateral changes and identical edits", () => {
    for (const [ours, theirs, expected] of [[original, incoming, incoming], [local, original, local], [local, local, local]]) {
      const model = buildMergeModel(original, ours, theirs), session = createMergeSession(model);
      expect(model.changes.some(change => change.conflict)).toBe(false);
      expect(session.text).toBe(expected);
      expect(session.choices).not.toContain("pending");
    }
  });
  it("migrates coarse drafts without losing text or assigning old choices by new index", () => {
    const model = buildMergeModel(original, local, incoming, disk);
    const saved = { text: original, choices: ["pending" as const], ranges: [{ from: 0, to: original.length }] };
    const recovered = restoreMergeSession(model, { content: original, mergeSession: saved }, disk);
    expect(recovered.text).toContain("signature extended");
    expect(recovered.text).toContain("headers: customErrorHandler");
    expect(model.changes.filter(change => recovered.choices[change.index] === "pending")).toHaveLength(1);
    expect(recovered.modelVersion).toBe(2);
  });
});
