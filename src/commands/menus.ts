/**
 * 界面菜单的命令编排。
 *
 * SCM 顶栏的「…」菜单、提交区的「更多提交操作」都不再各自维护一份动作列表，
 * 而是按这里的顺序从命令注册表取同一份定义：一次改动同时影响命令面板与菜单，
 * 可用性/置灰原因也保持一致。
 */

import type { CommandContext, CommandRegistry } from "./registry";

export type MenuId = "scm" | "commit";

/** `-` 表示分隔线。 */
export const menuOrder: Record<MenuId, string[]> = {
  scm: [
    "git.sync",
    "git.pull",
    "git.pullRebase",
    "git.pullFastForward",
    "git.push",
    "git.pushForce",
    "-",
    "git.fetch",
    "git.fetchPrune",
    "git.fetchAll",
    "-",
    "git.publishBranch",
    "-",
    "git.checkout",
    "git.branch",
    "git.mergeBranchQuick",
    "git.mergeBranch",
    "-",
    "git.stash",
    "git.stashIncludeUntracked",
    "git.stashPop",
    "git.stashApply",
    "git.stashDrop",
    "-",
    "git.cleanAll",
    "git.cleanUntracked",
    "-",
    "git.createTagQuick",
    "git.createTag",
    "git.pushTag",
    "-",
    "git.pullAdvanced",
    "git.pushAdvanced",
  ],
  commit: [
    "git.commit",
    "git.commitAll",
    "-",
    "git.commitAmend",
    "git.commitAllAmend",
    "-",
    "git.undoCommit",
  ],
};

export type MenuEntry =
  | { kind: "separator" }
  | { kind: "command"; id: string; title: string; disabledReason?: string };

export function buildMenuEntries(
  registry: CommandRegistry,
  ctx: CommandContext,
  menu: MenuId,
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  for (const id of menuOrder[menu]) {
    if (id === "-") {
      // 连续分隔线或首尾分隔线没有意义，直接跳过。
      if (!entries.length || entries[entries.length - 1].kind === "separator") continue;
      entries.push({ kind: "separator" });
      continue;
    }
    const command = registry.get(id);
    if (!command) continue;
    entries.push({
      kind: "command",
      id: command.id,
      title: command.title,
      disabledReason: command.disabledReason?.(ctx),
    });
  }
  while (entries.length && entries[entries.length - 1].kind === "separator") entries.pop();
  return entries;
}