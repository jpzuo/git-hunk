// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { compileFindRegex, findMatchesInLine } from "../inFileSearch";

describe("inFileSearch", () => {
  it("supports case-insensitive, whole-word, and regex searches safely", () => {
    const plain = compileFindRegex({
      query: "foo",
      caseSensitive: false,
      wholeWord: true,
      useRegex: false,
    });
    expect(plain.error).toBeNull();
    expect(findMatchesInLine("foo foobar FOO _foo", plain.regex)).toEqual([
      { start: 0, end: 3 },
      { start: 11, end: 14 },
    ]);

    const dense = "foo ".repeat(320);
    expect(findMatchesInLine(dense, plain.regex)).toHaveLength(200);
    const targeted = findMatchesInLine(dense, plain.regex, 300 * 4);
    expect(targeted).toHaveLength(201);
    expect(targeted[targeted.length - 1]).toEqual({ start: 1200, end: 1203 });

    const bad = compileFindRegex({
      query: "(unclosed",
      caseSensitive: false,
      wholeWord: false,
      useRegex: true,
    });
    expect(bad.regex).toBeNull();
    expect(bad.error).toBeTruthy();
  });
});
