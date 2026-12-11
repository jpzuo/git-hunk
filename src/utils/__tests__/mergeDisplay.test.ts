import { describe, expect, it } from "vitest";
import { buildMergeDisplay } from "../mergeDisplay";
import { buildMergeLayout, mapMergeLine } from "../mergeLayout";
import { buildMergeModel, chooseMergeChange, createMergeSession, editMergeSession, modelForFile } from "../mergeModel";
import type { ConflictMergeData } from "../../historyTypes";

const markers = (a: string, b: string) => "<<<<<<< HEAD\n" + a + "=======\n" + b + ">>>>>>> topic\n";
const shared = Array.from({ length: 45 }, (_, i) => "  <Row index='" + i + "' />\n").join("");
const block = (version: string) => "first=" + version + "\n" + shared + "last=" + version + "\n";
const base = "{\n" + block("base") + "}\n", ours = "{\n" + block("ours") + "}\n", theirs = "{\n" + block("theirs") + "}\n";
const initial = "{\n" + markers(block("ours"), block("theirs")) + "}\n";

describe("merge presentation fragments", () => {
  it("splits one logical Git conflict at common interior lines, keeping braces neutral", () => {
    const model = buildMergeModel(base, ours, theirs, initial);
    expect(model.changes).toHaveLength(2);
    const session = createMergeSession(model, initial), display = buildMergeDisplay(model, session, ours, theirs);
    const pending = display.filter(part => part.pending);
    expect(pending).toHaveLength(2);
    expect(pending.map(part => part.changeIndex)).toEqual([0, 1]);
    expect(pending.map(part => part.result)).toEqual([{ from: 1, to: 2 }, { from: 47, to: 48 }]);
    expect(pending.every(part => !session.text.slice(part.offsets.result.from, part.offsets.result.to).includes("<Row"))).toBe(true);
    const layout = buildMergeLayout(ours, session.text, theirs, display);
    expect(layout.blocks).toHaveLength(display.length);
    expect(Object.keys(layout)).toEqual(["blocks"]);
  });
  it("hides all visual markers of resolved blocks and restores them on undo", () => {
    const model = buildMergeModel(base, ours, theirs, initial), session = createMergeSession(model, initial);
    for (const choice of ["ours", "theirs", "base", "both", "manual"] as const) {
      const resolved = model.changes.reduce((next, change) => chooseMergeChange(model, next, change.index, choice), session);
      const display = buildMergeDisplay(model, resolved, ours, theirs);
      expect(display.some(part => part.pending || Object.values(part.painted).some(Boolean))).toBe(false);
      expect(display.every(part => Object.values(part.words).every(words => !words.length))).toBe(true);
      const undone = chooseMergeChange(model, resolved, 0, "pending");
      expect(buildMergeDisplay(model, undone, ours, theirs).filter(part => part.pending)).toHaveLength(1);
    }
  });
  it("keeps adjacent logical changes separate and preserves their ownership", () => {
    const model = buildMergeModel("a\nb\n", "A\nb\n", "a\nB\n");
    const session = { ...createMergeSession(model), text: model.base, choices: ["pending", "pending"] as const, ranges: [{ from: 0, to: 2 }, { from: 2, to: 4 }] };
    const editable = { ...session, choices: [...session.choices] };
    const display = buildMergeDisplay(model, editable, "A\nb\n", "a\nB\n");
    expect(display.filter(part => part.pending).map(part => part.changeIndex)).toEqual([0, 1]);
    const resolved = chooseMergeChange(model, editable, 0, "ours");
    expect(buildMergeDisplay(model, resolved, "A\nb\n", "a\nB\n").filter(part => part.pending).map(part => part.changeIndex)).toEqual([1]);
  });
  it("keeps fine-grained word highlights out of unchanged middle text", () => {
    const model = buildMergeModel("mode=base; stable(); name=base\n", "mode=local; stable(); name=local\n", "mode=remote; stable(); name=remote\n");
    const session = createMergeSession(model), display = buildMergeDisplay(model, session, model.changes[0].oursText, model.changes[0].theirsText);
    const middle = session.text.indexOf("stable()");
    expect(display.flatMap(part => part.words.result).every(span => span.to <= middle || span.from >= middle + 8)).toBe(true);
  });
  it("supports deletion, add/add, CRLF, empty ranges and EOF without NaN geometry", () => {
    for (const [base, ours, theirs] of [
      ["a\nold", "a", "a\nnew"], ["", "left\n", "right\n"], ["a\r\nb\r\n", "a\r\nB\r\n", "a\r\nC\r\n"],
      ["before\nold\nafter\n", "before\nafter\n", "before\nnew\nafter\n"],
    ]) {
      const model = buildMergeModel(base, ours, theirs), session = createMergeSession(model);
      for (const current of [session, chooseMergeChange(model, session, 0, "ours")]) {
        const display = buildMergeDisplay(model, current, ours, theirs), layout = buildMergeLayout(ours, current.text, theirs, display);
        expect(Object.keys(layout)).toEqual(["blocks"]);
        for (const side of ["ours", "result", "theirs"] as const) {
          for (const part of display) {
            expect(part.offsets[side].from).toBeGreaterThanOrEqual(0);
            expect(part.offsets[side].to).toBeGreaterThanOrEqual(part.offsets[side].from);
          }
        }
      }
    }
    const file = { base_content: null, ours_exists: true, theirs_exists: true, ours_content: "{\nleft\n}\n", theirs_content: "{\nright\n}\n", initial_result: markers("{\nleft\n}\n", "{\nright\n}\n") } as ConflictMergeData;
    const model = modelForFile(file), session = createMergeSession(model, file.initial_result);
    expect(buildMergeDisplay(model, session, file.ours_content!, file.theirs_content!).filter(part => part.pending).map(part => part.ours)).toEqual([{ from: 1, to: 2 }]);
  });
  it("keeps typed result edits and maps shared anchors through unequal replacements", () => {
    const model = buildMergeModel("a\nbase\nz\n", "a\nx\ny\nz\n", "a\nremote\nz\n");
    const initial = createMergeSession(model), at = initial.text.indexOf("base");
    const session = editMergeSession(initial, initial.text.slice(0, at) + "custom\nextra" + initial.text.slice(at + 4), [{ from: at, to: at + 4, insert: "custom\nextra" }]);
    const before = JSON.stringify(session), display = buildMergeDisplay(model, session, "a\nx\ny\nz\n", "a\nremote\nz\n");
    expect(JSON.stringify(session)).toBe(before);
    const layout = buildMergeLayout("a\nx\ny\nz\n", session.text, "a\nremote\nz\n", display);
    expect(mapMergeLine(layout, "ours", "theirs", 3)).toBe(2);
    expect(layout.blocks.every(block => !("height" in block) && !("row" in block))).toBe(true);
    expect(display.some(part => part.pending)).toBe(true);
  });
});


it("keeps unchanged sides quiet within a conflict containing unilateral fragments", () => {
  const base = "head\nshared docs\nsignature\nbody\nsignal\ntail\n";
  const ours = "head\nshared docs\nsignature local\nbody\nsignal\ntail\n";
  const theirs = "head\n@param incoming\nshared docs\nsignature remote\nbody\nheaders incoming\nsignal\ntail\n";
  const generated = buildMergeModel(base, ours, theirs);
  const model = { ...generated, changes: [{ ...generated.changes[0], index: 0,
    base: { from: 0, to: 6 }, ours: { from: 0, to: 6 }, theirs: { from: 0, to: 8 },
    baseText: base, oursText: ours, theirsText: theirs, oursChanged: true, theirsChanged: true, conflict: true }] };
  const session = { text: base, choices: ["pending" as const], ranges: [{ from: 0, to: base.length }] };
  const display = buildMergeDisplay(model, session, ours, theirs).filter(fragment => fragment.pending);
  expect(display).toHaveLength(3);
  const additions = display.filter(fragment => fragment.result.from === fragment.result.to);
  expect(additions).toHaveLength(2);
  for (const fragment of additions) {
    expect(fragment.painted).toEqual({ ours: false, result: true, theirs: true });
    expect(fragment.words.ours).toEqual([]);
  }
  const modified = display.find(fragment => fragment.result.from !== fragment.result.to)!;
  expect(modified.painted).toEqual({ ours: true, result: true, theirs: true });
});

it("still paints an actual source deletion when the result contains text", () => {
  const model = buildMergeModel("head\nold\ntail\n", "head\ntail\n", "head\nremote\ntail\n");
  const session = createMergeSession(model);
  const fragment = buildMergeDisplay(model, session, model.ours, model.theirs).find(part => part.pending)!;
  expect(fragment.ours.from).toBe(fragment.ours.to);
  expect(fragment.result.from).not.toBe(fragment.result.to);
  expect(fragment.painted.ours).toBe(true);
});
