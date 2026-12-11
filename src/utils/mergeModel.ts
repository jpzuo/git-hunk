import { compareLines } from "./mergeDiff";
import type { ConflictMergeData } from "../historyTypes";
import { cleanMergeAncestor, parseMergeMarkers, stripMergeMarkerLines } from "./mergeMarkers";
import { containsConflictMarker } from "./conflictResolution";

export type MergeChoice = "pending" | "edited" | "ours" | "theirs" | "both" | "base" | "manual";
export interface TextRange { from: number; to: number }
interface Edit { base: TextRange; side: TextRange }
export interface MergeChange {
  index: number;
  base: TextRange;
  ours: TextRange;
  theirs: TextRange;
  baseText: string;
  oursText: string;
  theirsText: string;
  oursChanged: boolean;
  theirsChanged: boolean;
  conflict: boolean;
}
export interface MergeModel { base: string; ours: string; theirs: string; changes: MergeChange[] }
export interface MergeSession {
  modelVersion?: number;
  text: string;
  choices: MergeChoice[];
  ranges: TextRange[];
}
export interface MergeTextEdit extends TextRange { insert: string }
export const normalizeMergeText = (text: string) => text.replace(/\r\n/g, "\n");
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function editsBetween(base: string[], side: string[]): Edit[] {
  const edits: Edit[] = [];
  let from = 0, peer = 0;
  const append = (to: number, peerTo: number) => {
    if (to > from || peerTo > peer) edits.push({ base: { from, to }, side: { from: peer, to: peerTo } });
  };
  compareLines(base, side).forEach((match, index) => {
    if (match < 0) return;
    append(index, match); from = index + 1; peer = match + 1;
  });
  append(base.length, side.length);
  return edits;
}

function overlap(a: TextRange, b: TextRange) {
  if (a.from === a.to && b.from === b.to) return a.from === b.from;
  if (a.from === a.to) return a.from > b.from && a.from < b.to;
  if (b.from === b.to) return b.from > a.from && b.from < a.to;
  return a.from < b.to && b.from < a.to;
}

export function buildMergeModel(baseText: string, oursText: string, theirsText: string, _conflictSource?: string | null): MergeModel {
  const base = linesOf(cleanMergeAncestor(normalizeMergeText(baseText)));
  const ours = linesOf(normalizeMergeText(oursText)), theirs = linesOf(normalizeMergeText(theirsText));
  const left = editsBetween(base, ours), right = editsBetween(base, theirs);
  const groups: { base: TextRange; edits: Edit[] }[] = [];
  for (const edit of [...left, ...right].sort((a, b) => a.base.from - b.base.from || a.base.to - b.base.to)) {
    const last = groups[groups.length - 1];
    if (last && (overlap(last.base, edit.base) || last.edits.some(item => overlap(item.base, edit.base)))) {
      last.base.to = Math.max(last.base.to, edit.base.to); last.edits.push(edit);
    } else groups.push({ base: { ...edit.base }, edits: [edit] });
  }
  const project = (group: typeof groups[number], edits: Edit[]) => {
    let from = group.base.from, length = group.base.to - group.base.from;
    for (const edit of edits) {
      const delta = edit.side.to - edit.side.from - (edit.base.to - edit.base.from);
      if (group.edits.includes(edit)) length += delta;
      else if (edit.base.to <= group.base.from) from += delta;
    }
    return { from, to: from + length };
  };
  return { base: base.join(""), ours: ours.join(""), theirs: theirs.join(""), changes: groups.map((group, index) => {
    const a = project(group, left), b = project(group, right);
    const original = base.slice(group.base.from, group.base.to).join("");
    const local = ours.slice(a.from, a.to).join(""), incoming = theirs.slice(b.from, b.to).join("");
    const oursChanged = original !== local, theirsChanged = original !== incoming;
    return { index, base: group.base, ours: a, theirs: b, baseText: original, oursText: local, theirsText: incoming,
      oursChanged, theirsChanged, conflict: oursChanged && theirsChanged && local !== incoming };
  }) };
}

export function mergeBoth(change: MergeChange) {
  const left = linesOf(change.oursText), right = linesOf(change.theirsText);
  let start = 0, end = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  while (end < left.length - start && end < right.length - start && left[left.length - end - 1] === right[right.length - end - 1]) end++;
  const leftPart = left.slice(start, left.length - end).join(""), rightPart = right.slice(start, right.length - end).join("");
  const separator = leftPart && rightPart && !leftPart.endsWith("\n") ? "\n" : "";
  return left.slice(0, start).join("") + leftPart + separator + rightPart + left.slice(left.length - end).join("");
}

function rangesInText(model: MergeModel, text: string): TextRange[] {
  const base = linesOf(model.base), result = linesOf(text), edits = editsBetween(base, result);
  const baseOffsets = [0]; base.forEach(line => baseOffsets.push(baseOffsets[baseOffsets.length - 1] + line.length));
  // Preserve adjacent three-way blocks even when a two-way diff joins them.
  const recognized: TextRange[] = [];
  let budget = 10_000;
  const failed = new Set<string>();
  const match = (index: number, at: number): boolean => {
    if (--budget < 0) return false;
    const baseAt = index ? baseOffsets[model.changes[index - 1].base.to] : 0;
    if (index === model.changes.length) return text.slice(at) === model.base.slice(baseAt);
    const cacheKey = index + ":" + at;
    if (failed.has(cacheKey)) return false;
    const change = model.changes[index];
    const context = model.base.slice(baseAt, baseOffsets[change.base.from]);
    if (!text.startsWith(context, at)) return false;
    const from = at + context.length;
    for (const candidate of new Set([change.baseText, change.oursText, change.theirsText, mergeBoth(change)])) {
      if (!text.startsWith(candidate, from)) continue;
      recognized[index] = { from, to: from + candidate.length };
      if (match(index + 1, from + candidate.length)) return true;
    }
    failed.add(cacheKey); return false;
  };
  if (model.changes.length < 500 && match(0, 0)) return recognized;
  const offsets = [0]; result.forEach(line => offsets.push(offsets[offsets.length - 1] + line.length));
  let previousEnd = 0;
  return model.changes.map(change => {
    const related = edits.filter(edit => overlap(change.base, edit.base) || (edit.base.from === change.base.from && edit.base.to === change.base.to));
    let from = change.base.from, length = change.base.to - change.base.from;
    for (const edit of edits) {
      const delta = edit.side.to - edit.side.from - (edit.base.to - edit.base.from);
      if (related.includes(edit)) length += delta;
      else if (edit.base.to <= change.base.from) from += delta;
    }
    const start = Math.max(previousEnd, offsets[Math.max(0, Math.min(result.length, from))]);
    const end = Math.max(start, offsets[Math.max(0, Math.min(result.length, from + length))]);
    previousEnd = end;
    return { from: start, to: end };
  });
}

/** Convert legacy Git-marker drafts to a clean result without dropping edits outside conflicts. */
export function createMergeSession(model: MergeModel, initial?: string | null): MergeSession {
  let text = initial == null ? model.base : normalizeMergeText(initial);
  const pending = new Set<number>();
  const changes = model.changes;
  const offsets = (text: string) => { let at = 0; return [...linesOf(text).map(line => { const start = at; at += line.length; return start; }), text.length]; };
  const oursOffsets = offsets(model.ours), theirsOffsets = offsets(model.theirs);
  let oursCursor = 0, theirsCursor = 0;
  let hadMarkers = false;
  const resolveMarkers = (source: string): string => {
    const blocks = parseMergeMarkers(source);
    if (!blocks.length) {
      if (containsConflictMarker(source)) hadMarkers = true;
      return stripMergeMarkerLines(source);
    }
    let output = "", cursor = 0;
    for (const block of blocks) {
      hadMarkers = true;
      const current = resolveMarkers(block.current), incoming = resolveMarkers(block.incoming);
      output += source.slice(cursor, block.from) + resolveBlock(current, incoming);
      cursor = block.to;
    }
    return stripMergeMarkerLines(output + source.slice(cursor));
  };
  const resolveBlock = (currentWithoutBase: string, incoming: string): string => {
    const oursAt = model.ours.indexOf(currentWithoutBase, oursCursor), theirsAt = model.theirs.indexOf(incoming, theirsCursor);
    if (oursAt >= 0) oursCursor = oursAt + currentWithoutBase.length;
    if (theirsAt >= 0) theirsCursor = theirsAt + incoming.length;
    const intersects = (from: number, to: number, start: number, length: number) => start >= 0 && (from === to ? from >= start && from <= start + length : from < start + length && to > start);
    const related = changes.filter(change => !pending.has(change.index) && (
      intersects(oursOffsets[change.ours.from], oursOffsets[change.ours.to], oursAt, currentWithoutBase.length) ||
      intersects(theirsOffsets[change.theirs.from], theirsOffsets[change.theirs.to], theirsAt, incoming.length)));
    if (!related.length) return currentWithoutBase;
    // Git can include shared context around a conflict, especially for add/add.
    // Replace only the changed source ranges instead of dropping that context.
    let replacement = currentWithoutBase;
    for (const change of [...related].reverse()) {
      if (change.conflict) pending.add(change.index);
      const from = oursOffsets[change.ours.from] - oursAt, to = oursOffsets[change.ours.to] - oursAt;
      if (oursAt >= 0 && from >= 0 && to <= replacement.length) replacement = replacement.slice(0, from) + (change.conflict ? change.baseText : change.oursChanged ? change.oursText : change.theirsText) + replacement.slice(to);
    }
    return stripMergeMarkerLines(replacement);
  };
  text = resolveMarkers(text);
  const incompleteMarkers = hadMarkers && !parseMergeMarkers(normalizeMergeText(initial ?? "")).length;
  const ranges = rangesInText(model, text);
  const choices = model.changes.map((change): MergeChoice => {
    if (pending.has(change.index) || (incompleteMarkers && change.conflict)) return "pending";
    const actual = text.slice(ranges[change.index].from, ranges[change.index].to);
    if (actual === change.oursText && actual !== change.baseText) return "ours";
    if (actual === change.theirsText && actual !== change.baseText) return "theirs";
    if (actual !== change.baseText) return "manual";
    return initial == null || hadMarkers ? "pending" : "base";
  });
  return applyAutomaticChanges(model, { modelVersion: 2, text, choices, ranges });
}

export function chooseMergeChange(model: MergeModel, session: MergeSession, index: number, choice: MergeChoice): MergeSession {
  const change = model.changes[index], range = session.ranges[index];
  if (!change || !range) return session;
  const replacement = choice === "ours" ? change.oursText : choice === "theirs" ? change.theirsText : choice === "both" ? mergeBoth(change) : choice === "manual" || choice === "edited" ? session.text.slice(range.from, range.to) : change.baseText;
  const delta = replacement.length - (range.to - range.from);
  return { modelVersion: 2, text: session.text.slice(0, range.from) + replacement + session.text.slice(range.to),
    choices: session.choices.map((value, i) => i === index ? choice : value),
    ranges: session.ranges.map((value, i) => i === index ? { from: range.from, to: range.from + replacement.length }
      : i > index ? { from: value.from + delta, to: value.to + delta } : value) };
}

/** Single-sided changes and identical edits never need conflict confirmation. */
function applyAutomaticChanges(model: MergeModel, session: MergeSession): MergeSession {
  let next = session;
  for (const change of model.changes) {
    if (change.conflict || next.choices[change.index] !== "pending") continue;
    const range = next.ranges[change.index];
    const actual = next.text.slice(range.from, range.to);
    if (change.oursChanged && actual === change.oursText) next = chooseMergeChange(model, next, change.index, "ours");
    else if (change.theirsChanged && actual === change.theirsText) next = chooseMergeChange(model, next, change.index, "theirs");
    else if (actual === change.baseText) next = chooseMergeChange(model, next, change.index, change.oursChanged ? "ours" : "theirs");
  }
  return next;
}
export function editMergeSession(session: MergeSession, text: string, edits: MergeTextEdit[]): MergeSession {
  const map = (position: number, after: boolean) => {
    let delta = 0;
    for (const edit of edits) {
      if (position < edit.from || (position === edit.from && !after)) break;
      if (position > edit.to || (position === edit.to && after)) delta += edit.insert.length - (edit.to - edit.from);
      else return edit.from + delta + (after ? edit.insert.length : 0);
    }
    return position + delta;
  };
  return { modelVersion: 2, text, ranges: session.ranges.map(range => ({ from: map(range.from, false), to: map(range.to, true) })),
    choices: session.choices.map((choice, index) => edits.some(edit => edit.from <= session.ranges[index].to && edit.to >= session.ranges[index].from) ? (choice === "pending" || choice === "edited" ? "edited" : "manual") : choice) };
}

export function restoreMergeSession(model: MergeModel, draft: { content: string; mergeSession?: MergeSession } | null, initial: string | null | undefined) {
  const saved = draft?.mergeSession;
  // Old drafts used coarse Git-marker groups. Re-project by text ranges, never by index.
  if (saved && saved.modelVersion !== 2 && saved.text === draft?.content && !containsConflictMarker(saved.text)
    && Array.isArray(saved.choices) && Array.isArray(saved.ranges) && saved.choices.length === saved.ranges.length
    && saved.ranges.every(range => range && Number.isInteger(range.from) && Number.isInteger(range.to) && range.from >= 0 && range.to >= range.from && range.to <= saved.text.length)) {
    const recovered = createMergeSession(model, saved.text);
    const choices = recovered.choices.map((choice, index): MergeChoice => {
      const range = recovered.ranges[index];
      const previous = saved.ranges.findIndex(old => overlap(range, old) || (range.from === old.from && range.to === old.to));
      const oldChoice = saved.choices[previous];
      return oldChoice === "pending" || oldChoice === "edited" ? oldChoice : choice;
    });
    return applyAutomaticChanges(model, { ...recovered, choices });
  }
  if (saved && typeof saved.text === "string" && saved.text === draft.content && Array.isArray(saved.choices) && Array.isArray(saved.ranges)
    && saved.choices.length === model.changes.length && saved.ranges.length === model.changes.length
    && saved.choices.every(choice => ["pending", "edited", "ours", "theirs", "both", "base", "manual"].includes(choice))
    && saved.ranges.every((range, index) => range && Number.isInteger(range.from) && Number.isInteger(range.to) && range.from >= (saved.ranges[index - 1]?.to ?? 0) && range.to >= range.from && range.to <= saved.text.length)) {
    if (!containsConflictMarker(saved.text)) return applyAutomaticChanges(model, saved);
    if (!parseMergeMarkers(saved.text).length) {
      const edits: MergeTextEdit[] = [];
      let offset = 0;
      for (const line of linesOf(saved.text)) {
        if (containsConflictMarker(line)) edits.push({ from: offset, to: offset + line.length, insert: "" });
        offset += line.length;
      }
      const repaired = editMergeSession(saved, stripMergeMarkerLines(saved.text), edits);
      return { ...repaired, choices: saved.choices.map((choice, index) => edits.some(edit => edit.from <= saved.ranges[index].to && edit.to >= saved.ranges[index].from) ? "pending" : choice) };
    }
    const recovered = createMergeSession(model, saved.text);
    const markerLines: number[] = [];
    let at = 0;
    for (const line of linesOf(saved.text)) { if (containsConflictMarker(line)) markerLines.push(at); at += line.length; }
    return { ...recovered, choices: recovered.choices.map((choice, index) => {
      const range = saved.ranges[index];
      return choice === "pending" || markerLines.some(at => at >= range.from && at <= range.to) ? "pending" : saved.choices[index];
    }) };
  }
  return createMergeSession(model, draft?.content ?? initial);
}

export function modelForFile(file: ConflictMergeData | null) {
  let base = file?.base_content ?? "";
  if (file && file.base_content === null && file.ours_exists && file.theirs_exists) {
    // Add/add files have no ancestor. Keep shared source lines as neutral context.
    const ours = linesOf(normalizeMergeText(file.ours_content ?? "")), theirs = linesOf(normalizeMergeText(file.theirs_content ?? ""));
    const mapping = compareLines(ours, theirs);
    base = ours.filter((_line, index) => mapping[index] >= 0).join("");
  }
  return buildMergeModel(base, file?.ours_content ?? "", file?.theirs_content ?? "", file?.initial_result);
}
