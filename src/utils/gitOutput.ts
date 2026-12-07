/**
 * Git 命令输出环形缓冲。
 *
 * 通知只放得下一句话，失败时用户往往还需要原始 stdout/stderr 才判断得出原因。
 * 这里保留最近若干条网络/写操作输出，供「查看输出」按需展开，不占用常驻界面。
 */

export interface GitOutputEntry {
  id: number;
  /** 记录时间（毫秒时间戳）。 */
  at: number;
  workspace: string;
  /** 面向用户的动作名，例如「同步」「推送」。 */
  label: string;
  stdout: string;
  stderr: string;
  ok: boolean;
}

const LIMIT = 50;

let entries: GitOutputEntry[] = [];
let sequence = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function recordGitOutput(entry: Omit<GitOutputEntry, "id" | "at">): void {
  const stdout = entry.stdout.trim();
  const stderr = entry.stderr.trim();
  // 完全静默的成功没有排查价值，不必占用缓冲。
  if (entry.ok && !stdout && !stderr) return;
  entries = [
    { ...entry, stdout, stderr, id: ++sequence, at: Date.now() },
    ...entries,
  ].slice(0, LIMIT);
  emit();
}

export function gitOutputEntries(): GitOutputEntry[] {
  return entries;
}

export function clearGitOutput(): void {
  if (!entries.length) return;
  entries = [];
  emit();
}

export function subscribeGitOutput(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
