/** Bounds caches by both entry count and estimated retained bytes. */
export class WeightedLru<T> {
  private entries = new Map<string, { value: T; weight: number }>();
  private weight = 0;
  constructor(
    private maxBytes: number,
    private maxEntries: number,
  ) {}
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: string, value: T, weight: number) {
    const previous = this.entries.get(key);
    if (previous) {
      this.weight -= previous.weight;
      this.entries.delete(key);
    }
    if (weight > this.maxBytes) return;
    this.entries.set(key, { value, weight });
    this.weight += weight;
    while (this.weight > this.maxBytes || this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.weight -= this.entries.get(oldest)!.weight;
      this.entries.delete(oldest);
    }
  }

  clear() {
    this.entries.clear();
    this.weight = 0;
  }
}
