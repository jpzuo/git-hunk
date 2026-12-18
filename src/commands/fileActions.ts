import type { Command, CommandContext } from "./registry";
import type { FileAction, GitFileTarget, RepoStatus } from "../types";

const actions = [
  { action: "stage", name: "暂存", english: "Stage" },
  { action: "unstage", name: "取消暂存", english: "Unstage" },
  { action: "discard", name: "丢弃", english: "Discard" },
] as const;

export function fileActionCandidates(status: RepoStatus, action: FileAction): GitFileTarget[] {
  if (action === "unstage") return status.staged.map(file => ({ path: file.path, area: "staged" }));
  return [
    ...status.unstaged.filter(file => file.status !== "conflicted").map(file => ({ path: file.path, area: "unstaged" as const })),
    ...status.untracked.map(file => ({ path: file.path, area: "untracked" as const })),
  ];
}

const areaNames = { staged: "已暂存", unstaged: "未暂存", untracked: "未跟踪" } as const;

export function buildFileCommands(): Command[] {
  return actions.flatMap(({ action, name, english }): Command[] => [
    {
      id: `git.${action}CurrentFile`, title: `Git: ${english} Current File (${name}当前文件)`, category: "Git", paletteGroup: "changes",
      keywords: [`${name}当前文件`, `${name}文件`, `${action} current file`],
      detail: ctx => ctx.activeFile ? `${ctx.activeFile.path} · ${areaNames[ctx.activeFile.area]}` : undefined,
      // 丢弃是不可逆动作：留在面板内展示真实文件范围并确认。
      paletteConfirm: action === "discard",
      run: ctx => ctx.applyFileAction!(action, [ctx.activeFile!], ctx.confirm),
    },
    {
      id: `git.${action}Files`, title: `Git: ${english} Files... (选择文件并${name}…)`, category: "Git", paletteGroup: "changes",
      keywords: [`${name}所选文件`, `${name}多个文件`, `选择文件并${name}`, `${action} files`, "多选文件"],
      detail: ctx => ctx.status ? `${fileActionCandidates(ctx.status, action).length} 个可${name}文件` : undefined,
      paletteLayer: true,
      run: ctx => ctx.openFileActionPicker!(action),
    },
    {
      id: `git.${action}CurrentHunk`, title: `Git: ${english} Current Hunk (${name}当前变更块)`, category: "Git", paletteGroup: "changes",
      keywords: [`${name}当前变更块`, `${name}当前hunk`, `${action} current hunk`, "局部修改"],
      detail: ctx => ctx.activeHunk ? `${ctx.activeHunk.path} · 第 ${ctx.activeHunk.index + 1} 个变更块` : undefined,
      paletteConfirm: action === "discard",
      run: ctx => ctx.applyHunkAction!(action, ctx.activeHunk!, ctx.confirm),
    },
  ]);
}

export const fileCommandIds = new Set(buildFileCommands().map(command => command.id));

export function fileCommandAvailability(id: string, ctx: CommandContext): string | undefined {
  const action = actions.find(item => id.startsWith(`git.${item.action}`))!.action;
  if (id.endsWith("Files")) {
    return fileActionCandidates(ctx.status!, action).length ? undefined : "当前没有符合条件的文件变更";
  }
  const hunk = id.endsWith("Hunk");
  const target = hunk ? ctx.activeHunk : ctx.activeFile;
  if (!target) return hunk ? "请先在工作区 Diff 中点击一个变更块" : "请先打开一个有变更的工作区文件";
  const candidates = fileActionCandidates(ctx.status!, action);
  if (!candidates.some(file => file.path === target.path && file.area === target.area)) {
    return action === "unstage" ? "请在已暂存区域选择文件或变更块" : "请在未暂存区域选择文件或变更块";
  }
  if (hunk && target.area === "untracked") return "未跟踪文件请使用文件级操作";
}
