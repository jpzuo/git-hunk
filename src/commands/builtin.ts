/**
 * 内置命令定义：按实际操作范围命名，支持中英文搜索。
 * 相同操作只展示一个主命令，旧 ID 通过 aliases 兼容。
 */

import { gitCommandAvailability, gitStateCommands } from "./availability";
import { buildFileCommands } from "./fileActions";
import { buildKeybindingHints } from "./keybindings";
import { createApi } from "../api";
import type { Command, CommandContext } from "./registry";
import type { StageArea } from "../types";

export function buildCommands(): Command[] {
  const requireRepo = (ctx: CommandContext) => ctx.repoPath !== null;
  const requireChanges = (ctx: CommandContext) =>
    ctx.repoPath !== null && ctx.hasChanges;

  const commands: Command[] = [
    { id: "file.save", title: "File: Save (保存文件)", category: "File", paletteGroup: "files", keywords: ["保存", "save"], enabled: ctx => Boolean(ctx.canSaveFile), run: ctx => ctx.saveFile?.() },
    { id: "file.saveAll", title: "File: Save All (保存全部)", category: "File", paletteGroup: "files", keywords: ["保存全部", "save all"], enabled: ctx => Boolean(ctx.hasDirtyDocuments), run: ctx => ctx.saveAllFiles?.() },
    ...buildFileCommands(),
    {
      id: "git.mergeBranch", paletteGroup: "branches",
      aliases: ["git.mergeBranchQuick"],
      title: "Git: Merge Branch into Current Branch (合并分支到当前分支)", category: "Git",
      keywords: ["merge", "合并分支", "合入"],
      detail: ctx => `选择来源分支，直接合并到 ${ctx.status?.branch ?? "当前分支"}`,
      run: ctx => {
        if (!ctx.openMergeBranchDialog) throw new Error("当前无法打开分支选择器");
        ctx.openMergeBranchDialog();
      },
    },
    {
      id: "git.createWorktree", paletteGroup: "workspace", title: "Git: Create Worktree (创建工作树)", category: "Git",
      keywords: ["worktree", "工作树", "创建工作树", "多工作区"],
      run: ctx => ctx.openCreateWorktreeDialog?.(),
    },
    {
      id: "git.cancelOperation", paletteGroup: "remote", title: "Git: Cancel Running Operation (取消正在执行的操作)", category: "Git",
      keywords: ["cancel", "取消操作", "停止推送"], enabled: requireRepo,
      run: async ctx => { await createApi(ctx.repoPath).cancelOperation(); },
    },
    {
      id: "git.publishBranch", paletteGroup: "remote", title: "Git: Publish Branch (发布分支)", category: "Git",
      keywords: ["publish", "发布分支", "设置上游"], enabled: requireRepo,
      run: async ctx => { await ctx.publishBranch?.(); },
    },
    {
      id: "git.continueOperation", paletteGroup: "branches", title: "Git: Continue Operation (继续合并/变基/拣选)", category: "Git",
      keywords: ["continue", "继续合并", "继续变基", "继续拣选"], enabled: requireRepo,
      run: async ctx => { const api = createApi(ctx.repoPath); await api.continueOperation(); await ctx.refresh(); await ctx.reloadHistory(); },
    },
    {
      id: "git.abortOperation", paletteGroup: "branches", title: "Git: Abort Current Operation (中止当前操作)", category: "Git",
      keywords: ["abort", "中止操作"], enabled: requireRepo,
      run: async ctx => { const api = createApi(ctx.repoPath); await api.abortOperation(); await ctx.refresh(); await ctx.reloadHistory(); const text = "已中止当前 Git 操作并恢复状态"; if (ctx.notify) ctx.notify({ kind: "info", text, source: ctx.repoPath, actions: [{ label: "查看变更", run: () => ctx.showView("changes") }] }); else ctx.showToast?.("info", text); },
    },
    // -------------------------------------------------------------------------
    // 1. Git: 提交 (Commit)
    // -------------------------------------------------------------------------
    {
      id: "git.commit", paletteGroup: "commits",
      aliases: ["git.commitStaged"],
      title: "Git: Commit Staged (提交已暂存)",
      category: "Git",
      keywords: ["commit", "ci", "提交", "提交已暂存", "commit staged", "提交暂存", "提交暂存区", "Git: Commit (提交)", "amend", "commit amend", "修改上一次提交", "重写提交", "commit staged amend", "修改已暂存提交", "暂存amend", "commit all", "全部提交", "暂存并提交", "提交所有", "commit all amend", "全部修改提交", "全部amend"],
      detail: ctx => {
        const staged = ctx.status?.staged.length ?? 0;
        const total = staged + (ctx.status?.unstaged.length ?? 0) + (ctx.status?.untracked.length ?? 0);
        return `已暂存 ${staged} 个 · 全部更改 ${total} 个 · 面板内可切换范围与 Amend`;
      },
      enabled: requireRepo,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const msg = ctx.getCommitMessage().trim();
        if (!msg) {
          ctx.showView("changes");
          ctx.focusCommitInput?.();
          ctx.showToast?.("info", "请输入提交信息后再执行提交");
          return;
        }
        await api.commit(msg, ctx.getCommitOptions?.());
        ctx.onCommitSucceeded?.();
        ctx.setCommitMessage("");
        await ctx.refresh();
        await ctx.reloadHistory();
        ctx.showToast?.("info", "已成功提交更改");
      },
    },
    {
      id: "git.commitAmend", paletteGroup: "commits",
      aliases: ["git.commitStagedAmend"],
      title: "Git: Commit Staged (Amend) (使用暂存内容修改上次提交)",
      category: "Git",
      keywords: ["amend", "commit amend", "修改上一次提交", "重写提交", "commit staged amend", "修改已暂存提交", "暂存amend"],
      enabled: requireRepo,
      hiddenInPalette: true,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const msg = ctx.getCommitMessage().trim();
        if (!msg) {
          ctx.showView("changes");
          ctx.focusCommitInput?.();
          ctx.showToast?.("info", "请输入修改后的提交信息");
          return;
        }
        await api.amend(msg, ctx.getCommitOptions?.());
        ctx.onCommitSucceeded?.();
        ctx.setCommitMessage("");
        await ctx.refresh();
        await ctx.reloadHistory();
        ctx.showToast?.("info", "已成功修改上一次提交 (Amend)");
      },
    },
    {
      id: "git.commitAll", paletteGroup: "commits",
      title: "Git: Commit All (暂存全部更改并提交)",
      category: "Git",
      keywords: ["commit all", "全部提交", "暂存并提交", "提交所有"],
      enabled: requireChanges,
      hiddenInPalette: true,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const msg = ctx.getCommitMessage().trim();
        if (!msg) {
          ctx.showView("changes");
          ctx.focusCommitInput?.();
          ctx.showToast?.("info", "请输入提交信息");
          return;
        }
        const status = await api.status();
        await api.stagePaths([...status.unstaged, ...status.untracked].map(file => file.path));
        await api.commit(msg, ctx.getCommitOptions?.());
        ctx.onCommitSucceeded?.();
        ctx.setCommitMessage("");
        await ctx.refresh();
        await ctx.reloadHistory();
        ctx.showToast?.("info", "已暂存所有文件并完成提交");
      },
    },
    {
      id: "git.commitAllAmend", paletteGroup: "commits",
      title: "Git: Commit All (Amend) (暂存全部更改并修改上次提交)",
      category: "Git",
      keywords: ["commit all amend", "全部修改提交", "全部amend"],
      enabled: requireRepo,
      hiddenInPalette: true,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const msg = ctx.getCommitMessage().trim();
        if (!msg) {
          ctx.showView("changes");
          ctx.focusCommitInput?.();
          ctx.showToast?.("info", "请输入修改后的提交信息");
          return;
        }
        const status = await api.status();
        await api.stagePaths([...status.unstaged, ...status.untracked].map(file => file.path));
        await api.amend(msg, ctx.getCommitOptions?.());
        ctx.onCommitSucceeded?.();
        ctx.setCommitMessage("");
        await ctx.refresh();
        await ctx.reloadHistory();
        ctx.showToast?.("info", "已暂存所有改动并修改提交 (Amend All)");
      },
    },
    {
      id: "git.undoCommit", paletteGroup: "commits",
      title: "Git: Undo Last Commit (撤消上次提交)",
      category: "Git",
      keywords: [
        "undo last commit",
        "undo commit",
        "撤消上次提交",
        "撤销提交",
        "reset soft",
        "head~1",
      ],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.undoCommit();
        await ctx.refresh();
        await ctx.reloadHistory();
        ctx.showView("changes");
        const text = "已撤消上次提交 (保留所有代码并退回暂存区)";
        if (ctx.notify) {
          ctx.notify({ kind: "info", text, source: ctx.repoPath, actions: [{ label: "查看变更", run: () => ctx.showView("changes") }] });
        } else {
          ctx.showToast?.("info", text);
        }
      },
    },

    // -------------------------------------------------------------------------
    // 2. Git: 暂存与取消暂存 (Stage / Unstage / Discard)
    // -------------------------------------------------------------------------
    {
      id: "git.stageAll", paletteGroup: "changes",
      title: "Git: Stage All Changes (暂存所有更改)",
      category: "Git",
      keywords: ["stage all", "add all", "git add .", "暂存所有更改", "全部暂存"],
      enabled: requireChanges,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const status = await api.status();
        await api.stagePaths([...status.unstaged, ...status.untracked].map(file => file.path));
        await ctx.refresh();
        ctx.showToast?.("info", "已暂存所有更改");
      },
    },
    {
      id: "git.stageAllTracked", paletteGroup: "changes",
      title: "Git: Stage All Tracked Changes (暂存所有已跟踪文件)",
      category: "Git",
      keywords: ["stage tracked", "暂存已跟踪", "暂存已跟踪文件"],
      enabled: requireChanges,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const status = await api.status();
        await api.stagePaths(status.unstaged.map(file => file.path));
        await ctx.refresh();
        ctx.showToast?.("info", "已暂存已跟踪文件的更改");
      },
    },
    {
      id: "git.stageAllUntracked", paletteGroup: "changes",
      title: "Git: Stage All Untracked Changes (暂存所有未跟踪新文件)",
      category: "Git",
      keywords: ["stage untracked", "暂存未跟踪", "暂存新文件"],
      enabled: requireChanges,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const status = await api.status();
        await api.stagePaths(status.untracked.map(file => file.path));
        await ctx.refresh();
        ctx.showToast?.("info", "已暂存未跟踪的新文件");
      },
    },
    {
      id: "git.unstageAll", paletteGroup: "changes",
      title: "Git: Unstage All Changes (取消暂存所有更改)",
      category: "Git",
      keywords: ["unstage all", "reset", "取消暂存所有更改", "全部取消暂存"],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.unstageAll();
        await ctx.refresh();
        ctx.showToast?.("info", "已取消暂存所有更改");
      },
    },
    {
      id: "git.cleanAll", paletteGroup: "changes",
      title: "Git: Discard All Changes (放弃所有更改)",
      category: "Git",
      keywords: [
        "discard all changes",
        "clean all",
        "放弃所有更改",
        "丢弃所有改动",
        "恢复工作区",
      ],
      enabled: requireChanges,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.discardAllChanges();
        await ctx.refresh();
        ctx.showToast?.("info", "已放弃工作区所有更改并清理未跟踪文件");
      },
    },
    {
      id: "git.cleanUntracked", paletteGroup: "changes",
      title: "Git: Clean (Discard All Untracked) (清理所有未跟踪文件)",
      category: "Git",
      keywords: ["clean untracked", "清理未跟踪", "删除新文件", "git clean"],
      enabled: requireChanges,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.cleanUntracked();
        await ctx.refresh();
        ctx.showToast?.("info", "已清理所有未跟踪文件");
      },
    },
    {
      id: "git.mergeAbort", paletteGroup: "branches",
      title: "Git: Merge (Abort) (中止合并)",
      category: "Git",
      keywords: ["merge abort", "abort merge", "中止合并", "取消合并", "git merge --abort"],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const res = await api.abortMerge();
        await ctx.refresh();
        await ctx.reloadHistory();
        const text = res.stdout.trim() || "已中止当前合并并恢复状态";
        if (ctx.notify) ctx.notify({ kind: "info", text, source: ctx.repoPath, actions: [{ label: "查看变更", run: () => ctx.showView("changes") }] });
        else ctx.showToast?.("info", text);
      },
    },
    {
      id: "git.rebaseAbort", paletteGroup: "branches",
      title: "Git: Rebase (Abort) (中止变基)",
      category: "Git",
      keywords: ["rebase abort", "abort rebase", "中止变基", "取消变基", "git rebase --abort"],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const res = await api.abortRebase();
        await ctx.refresh();
        await ctx.reloadHistory();
        const text = res.stdout.trim() || "已中止当前变基并恢复状态";
        if (ctx.notify) ctx.notify({ kind: "info", text, source: ctx.repoPath, actions: [{ label: "查看变更", run: () => ctx.showView("changes") }] });
        else ctx.showToast?.("info", text);
      },
    },
    {
      id: "git.cherryPickAbort", paletteGroup: "branches",
      title: "Git: Cherry Pick (Abort) (中止拣选)",
      category: "Git",
      keywords: ["cherry pick abort", "abort cherry pick", "中止拣选", "取消拣选", "git cherry-pick --abort"],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        const res = await api.abortCherryPick();
        await ctx.refresh();
        await ctx.reloadHistory();
        const text = res.stdout.trim() || "已中止当前拣选并恢复状态";
        if (ctx.notify) ctx.notify({ kind: "info", text, source: ctx.repoPath, actions: [{ label: "查看变更", run: () => ctx.showView("changes") }] });
        else ctx.showToast?.("info", text);
      },
    },

    // -------------------------------------------------------------------------
    // 4. Git: 远端网络同步 (Pull / Push / Fetch)
    // -------------------------------------------------------------------------
    {
      id: "git.sync", paletteGroup: "remote",
      title: "Git: Sync (同步：拉取并推送)",
      category: "Git",
      keywords: ["sync", "同步", "同步更改", "fetch pull push", "一键同步"],
      detail: () => "fetch → 整合 → push 一次完成；无上游时自动发布分支",
      enabled: requireRepo,
      run: ctx => ctx.syncChanges?.(),
    },
    {
      id: "git.pull", paletteGroup: "remote",
      title: "Git: Pull (拉取)",
      category: "Git",
      keywords: ["pull", "拉取", "更新", "git pull", "pull rebase", "拉取变基", "变基拉取", "pull --rebase", "pull ff only", "仅快进拉取", "pull advanced", "拉取高级", "指定远端拉取", "选择来源分支"],
      detail: ctx => ctx.status?.upstream
        ? `${ctx.status.upstream} → ${ctx.status.branch ?? "当前分支"} · 可在面板内改选来源与策略`
        : "面板内可选远端、来源分支与合并 / Rebase / 仅快进策略",
      enabled: requireRepo,
      paletteLayer: true,
      run: ctx => ctx.pullChanges?.(),
    },
    {
      id: "git.pullRebase", paletteGroup: "remote", title: "Git: Pull (Rebase) (变基拉取)", category: "Git",
      keywords: ["pull rebase", "拉取变基", "变基拉取", "pull --rebase"],
      detail: () => "按当前上游拉取并变基整合",
      hiddenInPalette: true,
      paletteLayer: true,
      run: ctx => ctx.pullChanges?.("rebase"),
    },
    {
      id: "git.pullFastForward", paletteGroup: "remote", title: "Git: Pull (Fast Forward Only) (仅快进拉取)", category: "Git",
      keywords: ["pull ff only", "仅快进拉取"],
      detail: () => "仅当能快进时整合，分叉则停止",
      hiddenInPalette: true,
      paletteLayer: true,
      run: ctx => ctx.pullChanges?.("ff_only"),
    },
    {
      id: "git.push", paletteGroup: "remote", title: "Git: Push (推送)", category: "Git",
      keywords: ["push", "推送", "上传代码", "git push", "push force", "Git: Push (Force)", "强制推送", "force with lease", "git push -f", "push advanced", "推送高级", "指定远端推送", "新建远端分支"],
      detail: ctx => ctx.status?.branch
        ? `${ctx.status.branch} → ${ctx.status.upstream ?? "远端新分支"} · 可在面板内改选目标与更多选项`
        : "面板内可选远端、目标分支与更多选项（含 force-with-lease 强推）",
      paletteLayer: true,
      run: ctx => ctx.pushChanges?.(),
    },
    {
      id: "git.pushForce", paletteGroup: "remote", title: "Git: Push (Force with Lease) (强制推送，检查远端版本)", category: "Git",
      keywords: ["push force", "Git: Push (Force)", "强制推送", "force with lease", "git push -f"],
      detail: () => "核对远端当前版本后再确认覆盖",
      hiddenInPalette: true,
      paletteLayer: true,
      run: ctx => ctx.pushForce?.(),
    },
    {
      id: "git.pullAdvanced", paletteGroup: "remote", title: "Git: Pull (Advanced)… (指定远端与策略拉取…)", category: "Git",
      keywords: ["pull advanced", "拉取高级", "指定远端拉取", "选择来源分支"],
      detail: () => "需要指定远端、来源分支或先看预览时使用",
      hiddenInPalette: true,
      paletteLayer: true,
      run: ctx => ctx.openRemoteWorkflow?.("pull"),
    },
    {
      id: "git.pushAdvanced", paletteGroup: "remote", title: "Git: Push (Advanced)… (指定远端与目标分支推送…)", category: "Git",
      keywords: ["push advanced", "推送高级", "指定远端推送", "新建远端分支"],
      detail: () => "需要指定远端、目标分支或新建远端分支时使用",
      hiddenInPalette: true,
      paletteLayer: true,
      run: ctx => ctx.openRemoteWorkflow?.("push"),
    },
    {
      id: "git.pushTags", paletteGroup: "tags",
      title: "Git: Push Tags (推送所有标签)",
      category: "Git",
      keywords: ["push tags", "推送标签", "推送所有标签", "git push --tags"],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.pushAllTags();
        ctx.showToast?.("info", "已推送所有本地标签至远端");
      },
    },
    {
      id: "git.fetch", paletteGroup: "remote",
      title: "Git: Fetch (提取默认远端，不修剪)",
      category: "Git",
      keywords: ["fetch", "提取", "提取远端", "拉取元数据"],
      enabled: requireRepo,
      run: ctx => ctx.fetchChanges?.({ all: false, prune: false }),
    },
    {
      id: "git.fetchPrune", paletteGroup: "remote",
      title: "Git: Fetch (Prune) (提取默认远端并修剪)",
      category: "Git",
      keywords: ["fetch prune", "提取并修剪", "清理远端失效分支", "fetch --prune"],
      enabled: requireRepo,
      run: ctx => ctx.fetchChanges?.({ all: false, prune: true }),
    },
    {
      id: "git.fetchAll", paletteGroup: "remote",
      title: "Git: Fetch From All Remotes (从所有远端提取，不修剪)",
      category: "Git",
      keywords: ["fetch all", "从所有远端提取", "获取所有远端"],
      enabled: requireRepo,
      run: ctx => ctx.fetchChanges?.({ all: true, prune: false }),
    },

    // -------------------------------------------------------------------------
    // 5. Git: Stash 储藏
    // -------------------------------------------------------------------------
    {
      id: "git.stash", paletteGroup: "stash",
      title: "Git: Stash (储藏已跟踪文件)",
      category: "Git",
      keywords: ["stash", "储藏", "保存工作区", "git stash", "stash include untracked", "储藏包括未跟踪", "包含未跟踪", "stash -u", "stash keep index", "储藏保留暂存", "保留暂存区", "keep-index"],
      detail: () => "面板内可选储藏说明、包含未跟踪文件与保留暂存区",
      enabled: requireChanges,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.stashSave("stashed from command palette", false, false);
        await ctx.refresh();
        ctx.showToast?.("info", "已储藏已跟踪文件的变更（不含未跟踪文件）");
      },
    },
    {
      id: "git.stashIncludeUntracked", paletteGroup: "stash",
      title: "储藏工作区（包含未跟踪文件）",
      category: "Git",
      keywords: [
        "stash include untracked",
        "储藏包括未跟踪",
        "包含未跟踪",
        "stash -u",
        "未暂存",
        "unstaged",
      ],
      detail: () => "仅储藏未暂存的更改和未跟踪文件，保留暂存区",
      enabled: requireChanges,
      hiddenInPalette: true,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.stashSave("stashed from command palette", true, true);
        await ctx.refresh();
        ctx.showToast?.("info", "已储藏未暂存更改（包含未跟踪文件），暂存区已保留");
      },
    },
    {
      id: "git.stashKeepIndex", paletteGroup: "stash",
      title: "Git: Stash (Keep Index) (储藏已跟踪文件并保留暂存区)",
      category: "Git",
      keywords: ["stash keep index", "储藏保留暂存", "保留暂存区", "keep-index"],
      enabled: requireChanges,
      hiddenInPalette: true,
      paletteLayer: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.stashSave("stashed from command palette", false, true);
        await ctx.refresh();
        ctx.showToast?.("info", "已储藏已跟踪文件的变更并保留暂存区（不含未跟踪文件）");
      },
    },
    {
      id: "git.stashPop", paletteGroup: "stash",
      aliases: ["git.stashPopLatest"],
      title: "Git: Stash Pop (弹出最新储藏)",
      category: "Git",
      keywords: ["stash pop", "弹出储藏", "恢复储藏", "应用并丢弃储藏", "stash pop latest", "弹出最新储藏", "恢复最新"],
      enabled: requireRepo,
      hiddenInPalette: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.stashPop(0);
        await ctx.refresh();
        ctx.showToast?.("info", "已弹出最新的储藏记录 (Pop)");
      },
    },
    {
      id: "git.stashApplyLatest", paletteGroup: "stash",
      title: "Git: Stash Apply Latest (应用最新储藏)",
      category: "Git",
      keywords: ["stash apply latest", "应用最新储藏", "apply stash"],
      detail: () => "仅取最新的一条记录",
      enabled: requireRepo,
      hiddenInPalette: true,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.stashApply(0);
        await ctx.refresh();
        ctx.showToast?.("info", "已应用最新储藏记录 (保留在栈中)");
      },
    },
    {
      id: "git.stashApply", paletteGroup: "stash",
      title: "Git: Stash Apply… (应用指定储藏)",
      category: "Git",
      keywords: ["stash apply", "应用储藏", "选择储藏", "apply stash record", "stash pop", "弹出储藏", "恢复储藏", "stash pop latest", "应用最新储藏", "apply stash"],
      detail: ctx => ctx.stashCount != null ? `${ctx.stashCount} 条储藏记录可选` : "在面板内选择储藏记录",
      enabled: requireRepo,
      paletteLayer: true,
      run: async (ctx) => {
        if (!ctx.requestPick) {
          ctx.showToast?.("error", "当前无法打开选择器");
          return;
        }
        const api = createApi(ctx.repoPath);
        const stashes = await api.stashes();
        if (!stashes.length) {
          ctx.showToast?.("error", "当前没有 Stash 储藏记录");
          return;
        }
        const picked = await ctx.requestPick({
          title: "选择要应用的储藏",
          placeholder: "输入以筛选储藏…",
          items: stashes.map(stash => ({
            id: String(stash.index),
            label: stash.message || stash.name,
            description: stash.name,
          })),
        });
        if (picked === null) return;
        const index = Number(picked);
        if (Number.isNaN(index)) {
          ctx.showToast?.("error", "储藏记录序号无效");
          return;
        }
        const result = await api.stashApply(index);
        await ctx.refresh();
        ctx.showToast?.("info", result.stdout.trim() || `已应用 stash@{${index}}`);
      },
    },
    {
      id: "git.stashDrop", paletteGroup: "stash",
      title: "Git: Stash Drop… (删除指定储藏)",
      category: "Git",
      keywords: ["stash drop", "删除储藏", "删除储藏记录", "drop stash record"],
      detail: () => "在面板内选择储藏记录并确认删除；不可恢复",
      enabled: requireRepo,
      paletteLayer: true,
      run: async (ctx) => {
        if (!ctx.requestPick) {
          ctx.showToast?.("error", "当前无法打开选择器");
          return;
        }
        const api = createApi(ctx.repoPath);
        const stashes = await api.stashes();
        if (!stashes.length) {
          ctx.showToast?.("error", "当前没有 Stash 储藏记录");
          return;
        }
        const picked = await ctx.requestPick({
          title: "选择要删除的储藏",
          placeholder: "输入以筛选储藏…",
          items: stashes.map(stash => ({
            id: String(stash.index),
            label: stash.message || stash.name,
            description: stash.name,
          })),
        });
        if (picked === null) return;
        const index = Number(picked);
        if (Number.isNaN(index)) {
          ctx.showToast?.("error", "储藏记录序号无效");
          return;
        }
        const target = stashes.find(stash => stash.index === index);
        if (ctx.confirm && !await ctx.confirm({
          title: "删除这条储藏？",
          workspace: ctx.repoPath ?? "",
          paths: [`${target?.name ?? `stash@{${index}}`}: ${target?.message ?? ""}`],
          detail: "将永久删除该储藏记录，无法通过 Git 恢复。",
          itemLabel: "储藏记录",
        })) return;
        const result = await api.stashDrop(index);
        await ctx.refresh();
        ctx.showToast?.("info", result.stdout.trim() || `已丢弃 stash@{${index}}`);
      },
    },
    {
      id: "git.stashBranch", paletteGroup: "stash",
      title: "Git: Stash Create Branch (基于储藏创建分支)",
      category: "Git",
      keywords: ["stash branch", "基于储藏创建分支", "从储藏新建分支"],
      enabled: requireRepo,
      run: async (ctx) => {
        if (!ctx.requestPick) {
          ctx.showToast?.("error", "当前无法打开选择器");
          return;
        }
        const api = createApi(ctx.repoPath);
        const stashes = await api.stashes();
        if (!stashes.length) {
          ctx.showToast?.("error", "当前没有 Stash 储藏记录");
          return;
        }
        const picked = await ctx.requestPick({
          title: "选择储藏作为新分支起点",
          placeholder: "输入以筛选储藏…",
          items: stashes.map(stash => ({
            id: String(stash.index),
            label: stash.message || stash.name,
            description: stash.name,
          })),
        });
        if (picked === null) return;
        const index = Number(picked);
        if (Number.isNaN(index)) {
          ctx.showToast?.("error", "请先选择一条储藏记录");
          return;
        }
        const branchName = (await ctx.requestPick({
          title: "新分支名称",
          placeholder: "输入新分支名称后回车…",
          items: [],
          allowFreeText: true,
        }))?.trim();
        if (!branchName) return;
        const result = await api.stashBranch(branchName, index);
        await ctx.refresh();
        ctx.showToast?.("info", result.stdout.trim() || `已基于储藏创建分支 ${branchName}`);
      },
    },
    {
      id: "git.stashDropAll", paletteGroup: "stash",
      title: "Git: Stash Drop All (清空所有储藏)",
      category: "Git",
      keywords: ["stash drop all", "stash clear", "清空所有储藏", "删除所有储藏"],
      enabled: requireRepo,
      run: async (ctx) => {
        const api = createApi(ctx.repoPath);
        await api.stashClear();
        await ctx.refresh();
        ctx.showToast?.("info", "已清空所有 Stash 储藏记录");
      },
    },
    {
      id: "git.stashView", paletteGroup: "stash",
      title: "Git: Stash View (查看储藏列表)",
      category: "Git",
      keywords: ["stash view", "查看储藏", "stash list", "储藏列表"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.showView("stash");
      },
    },

    // -------------------------------------------------------------------------
    // 6. Git: 标签 (Tag)
    // -------------------------------------------------------------------------
    {
      id: "git.createTag", paletteGroup: "tags",
      title: "Git: Create Tag... (创建标签)",
      category: "Git",
      keywords: ["create tag", "tag", "新建标签", "创建标签", "打标"],
      detail: () => "可指定名称、目标提交、说明与推送选项",
      enabled: requireRepo,
      run: (ctx) => {
        if (ctx.openCreateTagDialog) {
          ctx.openCreateTagDialog();
        } else {
          ctx.openTagManager?.();
        }
      },
    },
    {
      id: "git.createTagQuick", paletteGroup: "tags",
      title: "Git: Create Tag at HEAD… (在当前提交新建轻量标签)",
      category: "Git",
      keywords: ["quick tag", "轻量标签", "快速打标", "create tag at head"],
      detail: () => "输入名称即可，不带说明、不推送",
      enabled: requireRepo,
      run: async (ctx) => {
        if (!ctx.requestPick) {
          ctx.showToast?.("error", "当前无法打开输入框");
          return;
        }
        const name = (await ctx.requestPick({
          title: "新建标签",
          placeholder: "输入标签名称后回车…",
          items: [],
          allowFreeText: true,
        }))?.trim();
        if (!name) return;
        const api = createApi(ctx.repoPath);
        await api.createTag(name);
        await ctx.refresh();
        ctx.showToast?.("info", `已创建标签 "${name}"`);
      },
    },
    {
      id: "git.pushTag", paletteGroup: "tags",
      title: "Git: Push Tag… (推送指定标签)",
      category: "Git",
      keywords: ["push tag", "推送标签", "推送单个标签"],
      detail: () => "选择并只推送一个标签",
      enabled: requireRepo,
      run: async (ctx) => {
        if (!ctx.requestPick) {
          ctx.showToast?.("error", "当前无法打开选择器");
          return;
        }
        const api = createApi(ctx.repoPath);
        const tags = await api.tags();
        if (!tags.length) {
          ctx.showToast?.("error", "当前没有本地标签");
          return;
        }
        const picked = await ctx.requestPick({
          title: "选择要推送的标签",
          placeholder: "输入以筛选标签…",
          items: tags.map(tag => ({
            id: tag.name,
            label: tag.name,
            description: tag.target_oid.slice(0, 8),
            detail: tag.target_summary,
          })),
        });
        if (!picked) return;
        const result = await api.pushTag(picked);
        ctx.showToast?.("info", result.stdout.trim() || `已推送标签 "${picked}"`);
      },
    },

    // -------------------------------------------------------------------------
    // 7. Git: 视图与全局操作 (View & Global)
    // -------------------------------------------------------------------------
    {
      id: "git.revealInSideBar", paletteGroup: "changes",
      title: "Git: Focus on Source Control View (聚焦到工作区)",
      category: "Git",
      keywords: ["source control", "changes", "变更", "暂存", "工作区", "源代码管理"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.showView("changes");
      },
    },
    {
      id: "git.viewHistory", paletteGroup: "commits",
      title: "Git: View Commit History (查看提交历史列表)",
      category: "Git",
      keywords: ["history", "log", "commits", "提交历史", "提交记录", "历史列表"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.showView("history");
      },
    },
    {
      id: "git.viewFiles", paletteGroup: "files",
      title: "View: Show File Explorer (查看文件目录)",
      category: "View",
      keywords: ["files", "explorer", "file tree", "文件目录", "资源管理器", "浏览文件", "预览"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.showView("files");
      },
    },
    // ---------------- 资源管理器文件操作（对齐 VS Code Explorer） ----------------
    {
      id: "explorer.search", paletteGroup: "files",
      title: "Explorer: Search Files and Folders (资源管理器：搜索目录或文件名)",
      category: "File",
      keywords: ["search", "filter", "find", "搜索", "筛选", "文件名", "目录", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.focusSearch(); },
    },
    {
      id: "explorer.newFile", paletteGroup: "files",
      title: "Explorer: New File… (资源管理器：新建文件)",
      category: "File",
      keywords: ["new file", "create file", "新建文件", "创建文件", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.newFile(); },
    },
    {
      id: "explorer.newFolder", paletteGroup: "files",
      title: "Explorer: New Folder… (资源管理器：新建文件夹)",
      category: "File",
      keywords: ["new folder", "new directory", "新建文件夹", "创建目录", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.newFolder(); },
    },
    {
      id: "explorer.rename", paletteGroup: "files",
      title: "Explorer: Rename… (资源管理器：重命名)",
      category: "File",

      keywords: ["rename", "重命名", "改名", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.rename(); },
    },
    {
      id: "explorer.delete", paletteGroup: "files",
      title: "Explorer: Delete (资源管理器：删除)",
      category: "File",

      keywords: ["delete", "remove", "删除", "移入回收站", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.delete(false); },
    },
    {
      id: "explorer.deletePermanent", paletteGroup: "files",
      title: "Explorer: Delete Permanently (资源管理器：永久删除)",
      category: "File",

      keywords: ["delete permanently", "永久删除", "彻底删除", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.delete(true); },
    },
    {
      id: "explorer.copy", paletteGroup: "files",
      title: "Explorer: Copy (资源管理器：复制)",
      category: "File",

      keywords: ["copy", "复制", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.copy(false); },
    },
    {
      id: "explorer.cut", paletteGroup: "files",
      title: "Explorer: Cut (资源管理器：剪切)",
      category: "File",

      keywords: ["cut", "剪切", "移动", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.copy(true); },
    },
    {
      id: "explorer.paste", paletteGroup: "files",
      title: "Explorer: Paste (资源管理器：粘贴)",
      category: "File",

      keywords: ["paste", "粘贴", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => { ctx.showView("files"); ctx.explorer?.paste(); },
    },
    {
      id: "explorer.refresh", paletteGroup: "files",
      title: "Explorer: Refresh (资源管理器：刷新)",
      category: "File",
      keywords: ["refresh", "reload", "刷新", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => ctx.explorer?.refresh(),
    },
    {
      id: "explorer.collapseAll", paletteGroup: "files",
      title: "Explorer: Collapse All (资源管理器：全部折叠)",
      category: "File",
      keywords: ["collapse", "fold", "折叠", "收起", "资源管理器"],
      enabled: (ctx) => requireRepo(ctx) && Boolean(ctx.explorer),
      run: (ctx) => ctx.explorer?.collapseAll(),
    },
    {
      id: "view.searchFiles", paletteGroup: "files",
      title: "View: Search in Files (全局搜索文件内容)",
      category: "View",
      keywords: ["search", "find", "grep", "global search", "全局搜索", "查找内容", "正则表达式"],
      enabled: requireRepo,
      run: (ctx) => {
        if (ctx.openGlobalSearch) {
          ctx.openGlobalSearch();
        } else {
          ctx.showView("search");
        }
      },
    },
    {
      id: "view.findInFile", paletteGroup: "files",
      title: "View: Find in Active File (在当前文件/对比中查找)",
      category: "View",
      keywords: ["find", "search", "in file", "查找", "文件内搜索", "正则表达式"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.findInFile?.();
      },
    },
    {
      id: "view.scripts", paletteGroup: "scripts",
      title: "View: Show Project Scripts (查看并运行项目脚本)",
      category: "View",
      keywords: ["scripts", "tasks", "run", "pnpm", "npm", "cargo", "脚本", "任务", "启动服务"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.showView("scripts");
      },
    },
    {
      id: "git.viewBranches", paletteGroup: "branches",
      title: "Git: Manage Branches... (切换、创建、重命名或删除分支…)",
      category: "Git",
      keywords: ["branches", "分支管理", "分支列表"],
      detail: ctx => ctx.status?.branch ? `当前分支 ${ctx.status.branch}` : undefined,
      enabled: requireRepo,
      paletteLayer: true,
      run: (ctx) => {
        ctx.openBranchQuickPick?.("manage");
      },
    },
    ...([
      { id: "git.checkout", mode: "checkout", title: "Git: Switch Branch... (切换分支…)",
        keywords: ["checkout", "switch", "检出到", "分支切换", "切换分支", "Git: Checkout to"] },
      { id: "git.branch", mode: "create", title: "Git: Create Branch... (创建分支…)",
        keywords: ["create branch", "new branch", "新建分支", "创建分支"] },
      { id: "git.renameBranch", mode: "rename", title: "Git: Rename Branch... (重命名分支…)",
        keywords: ["rename branch", "重命名分支", "修改分支名"] },
      { id: "git.deleteBranch", mode: "delete", title: "Git: Delete Branch... (删除分支…)",
        keywords: ["delete branch", "删除分支", "移除分支"] },
    ] as const).map(({ id, mode, title, keywords }): Command => ({
      id, title, category: "Git", paletteGroup: "branches", keywords: [...keywords], enabled: requireRepo,
      detail: ctx => ctx.status?.branch ? `当前分支 ${ctx.status.branch}` : undefined,
      paletteLayer: true,
      run: ctx => ctx.openBranchQuickPick?.(mode),
    })),
    {
      id: "git.viewTags", paletteGroup: "tags",
      aliases: ["git.deleteTag"],
      title: "Git: Manage Tags... (查看、检出、删除或推送标签…)",
      category: "Git",
      keywords: ["tags", "标签管理", "标签列表", "delete tag", "删除标签", "移除标签", "Git: Delete Tag"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.openTagManager?.();
      },
    },
    {
      id: "git.refresh", paletteGroup: "workspace",
      title: "Git: Refresh (刷新)",
      category: "Git",
      keywords: ["refresh", "reload", "刷新", "重载状态"],
      enabled: requireRepo,
      run: async (ctx) => {
        await ctx.refresh();
        await ctx.reloadHistory();
        ctx.showToast?.("info", "已刷新 Git 仓库状态");
      },
    },
    {
      id: "git.openDiff", paletteGroup: "changes",
      title: "Git: Open Changes Diff (查看文件对比)",
      category: "Git",
      keywords: ["diff", "compare", "查看对比", "差异"],
      detail: (ctx) => {
        const total =
          (ctx.status?.staged.length ?? 0) +
          (ctx.status?.unstaged.length ?? 0) +
          (ctx.status?.untracked.length ?? 0);
        return total > 1 ? `在 ${total} 个变更文件中选择…` : undefined;
      },
      enabled: requireChanges,
      run: async (ctx) => {
        const status = ctx.status;
        const candidates = [
          ...(status?.staged ?? []).map(file => ({ path: file.path, area: "staged" as const })),
          ...(status?.unstaged ?? []).map(file => ({ path: file.path, area: "unstaged" as const })),
          ...(status?.untracked ?? []).map(file => ({ path: file.path, area: "untracked" as const })),
        ];
        const onlyOne = candidates.length === 1 ? candidates[0] : null;
        let targetPath: string | undefined = onlyOne?.path;
        let targetArea: StageArea | undefined = onlyOne?.area;
        if (!onlyOne) {
          const picked = ctx.requestPick ? await ctx.requestPick({
            title: "选择要查看对比的文件",
            placeholder: "输入以筛选文件…",
            items: candidates.map(file => ({
              id: JSON.stringify({ path: file.path, area: file.area }),
              label: file.path,
              description: file.area === "staged" ? "已暂存" : file.area === "unstaged" ? "变更" : "未跟踪",
              detail: file.area === "staged" ? "已暂存" : file.area === "unstaged" ? "未暂存变更" : "未跟踪文件",
            })),
          }) : null;
          if (!picked) return;
          try {
            const parsed = JSON.parse(picked) as { path?: string; area?: StageArea };
            targetPath = parsed.path;
            targetArea = parsed.area;
          } catch {
            targetPath = picked;
          }
        }
        if (!targetPath) return;
        ctx.showView("changes");
        ctx.openDiff(targetPath, targetArea);
      },
    },

    // -------------------------------------------------------------------------
    // 8. Workspace: 工作区管理
    // -------------------------------------------------------------------------
    {
      id: "workspace.open", paletteGroup: "workspace",
      title: "Workspace: Open Workspace... (打开本地工作区/仓库...)",
      category: "Workspace",
      keywords: ["open", "workspace", "repo", "folder", "工作区", "打开"],
      run: (ctx) => {
        ctx.openWorkspaceDialog?.();
      },
    },
    {
      id: "workspace.close", paletteGroup: "workspace",
      title: "Workspace: Close Workspace (关闭当前工作区)",
      category: "Workspace",
      keywords: ["close", "workspace", "关闭工作区", "关闭"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.closeCurrentWorkspace?.();
      },
    },
    {
      id: "workspace.next", paletteGroup: "workspace",
      title: "Workspace: Next Workspace (切换到下一个工作区)",
      category: "Workspace",
      keywords: ["next", "workspace", "下一个", "切换工作区"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.nextWorkspace?.();
      },
    },
    {
      id: "workspace.prev", paletteGroup: "workspace",
      title: "Workspace: Previous Workspace (切换到上一个工作区)",
      category: "Workspace",
      keywords: ["prev", "previous", "workspace", "上一个", "切换工作区"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.prevWorkspace?.();
      },
    },
    {
      id: "workspace.catalog", paletteGroup: "workspace",
      title: "Workspace: Manage Repositories & Groups (打开仓库与项目分组管理中心)",
      category: "Workspace",
      keywords: ["catalog", "manage", "groups", "worktree", "仓库管理", "项目分组"],
      run: (ctx) => {
        ctx.openCatalogPanel?.();
      },
    },
    {
      id: "workspace.closeOthers", paletteGroup: "workspace",
      title: "Workspace: Close Other Workspaces (关闭其他工作区)",
      category: "Workspace",
      keywords: ["close others", "关闭其他工作区", "关闭其他"],
      enabled: requireRepo,
      run: (ctx) => {
        ctx.closeOtherWorkspaces?.();
      },
    },
    // -------------------------------------------------------------------------
    // 应用与更新
    // -------------------------------------------------------------------------
    {
      id: "app.showAbout", paletteGroup: "app",
      aliases: ["app.checkUpdates"],
      title: "App: About & Updates... (关于与检查更新…)",
      category: "App",
      keywords: [
        "about", "version", "关于", "版本", "信息", "关于隙光", "关于 Hunklight", "隙光", "Hunklight",
        "update", "upgrade", "检查更新", "更新", "升级", "App: Check for Updates", "App: About Hunklight",
        "关于 git-hunk", "App: About git-hunk",
      ],
      run: (ctx) => {
        ctx.openUpdaterDialog?.();
      },
    },
    // -------------------------------------------------------------------------
    // 视图缩放
    // -------------------------------------------------------------------------
    {
      id: "view.zoomIn", paletteGroup: "app",
      title: "View: Zoom In (放大界面)",
      category: "View",
      keywords: ["zoom in", "zoom", "放大", "缩放", "界面放大", "ctrl+="],
      run: (ctx) => {
        ctx.zoomIn?.();
      },
    },
    {
      id: "view.zoomOut", paletteGroup: "app",
      title: "View: Zoom Out (缩小界面)",
      category: "View",
      keywords: ["zoom out", "zoom", "缩小", "缩放", "界面缩小", "ctrl+-"],
      run: (ctx) => {
        ctx.zoomOut?.();
      },
    },
    {
      id: "view.zoomReset", paletteGroup: "app",
      title: "View: Reset Zoom (重置缩放)",
      category: "View",
      keywords: ["reset zoom", "zoom", "重置缩放", "默认缩放", "100%", "ctrl+0"],
      run: (ctx) => {
        ctx.resetZoom?.();
      },
    },
  ];
  const hints = buildKeybindingHints();
  return commands.map(command => {
    // 快捷键只在 keybindings.ts 里维护一份，这里回填成展示用的 hint。
    const hint = hints.get(command.id);
    const withHint: Command = hint ? { ...command, keybindingHint: hint } : command;
    if (!withHint.id.startsWith("git.")) return withHint;
    return {
      ...withHint,
      revalidate: gitStateCommands.has(withHint.id) || withHint.id === "git.cancelOperation",
      disabledReason: ctx => gitCommandAvailability(withHint.id, ctx),
      enabled: ctx => !gitCommandAvailability(withHint.id, ctx),
    };
  });
}
