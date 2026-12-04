import { describe, expect, it } from "vitest";
import { WeightedLru } from "../weightedLru";

describe("memory-bounded caches", () => {
  it("keeps frequently used entries and evicts by retained bytes", () => {
    const cache = new WeightedLru<string>(10, 10);
    cache.set("a", "a", 4);
    cache.set("b", "b", 4);
    expect(cache.get("a")).toBe("a");
    cache.set("c", "c", 4);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("a");
    cache.set("too-large", "large", 20);
    expect(cache.get("too-large")).toBeUndefined();
    expect(cache.get("c")).toBe("c");
  });
});
