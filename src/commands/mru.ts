/**
 * 命令使用历史（MRU）。
 *
 * VS Code 的命令面板在空查询时优先展示最近使用过的命令，命中数相同时也会用它
 * 打破平局。这里只是同一份数据的最小实现，读写都容忍本地存储不可用。
 */

const KEY = "git-hunk.command.mru";
const LIMIT = 50;

let cache: string[] | null = null;

function read(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

export function recentCommandIds(): string[] {
  cache ??= read();
  return cache;
}

export function recordCommandUse(id: string): void {
  const next = [id, ...recentCommandIds().filter((item) => item !== id)].slice(0, LIMIT);
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 忽略：历史只影响排序，写不进去不影响命令执行。
  }
}

export function resetRecentCommands(): void {
  cache = [];
  try {
    localStorage.removeItem(KEY);
  } catch {
    // 忽略。
  }
}
