//! Git 扩展操作：分支管理、远程同步（Push/Pull/Fetch）、Stash 储藏、Tag 标签。
//!
//! 设计取向：
//! - 本地快速元数据读取、Tag 与分支创建/删除走 `git2` (libgit2)；
//! - 检出、Stash 应用、网络操作（Push/Pull/Fetch）统一走系统 `git` CLI，
//!   以无缝承载用户的系统凭据助手（GCM）、SSH 密钥与环境变量。

use std::path::Path;
use std::time::Duration;

use git2::{BranchType, ObjectType, Oid, Repository};

use crate::error::{AppError, AppResult};
use crate::model::{BranchInfo, RemoteInfo, StashInfo, SyncResult, TagInfo};

#[path = "branch_merge.rs"]
mod branch_merge;
pub use branch_merge::{
    MergeMode, MergePlan, MergeResult, execute_merge, prepare_merge, read_merge_result,
};

const LOCAL_GIT_CLI_TIMEOUT: Duration = Duration::from_secs(30);
const NETWORK_GIT_CLI_TIMEOUT: Duration = Duration::from_secs(120);

// ---------------------------------------------------------------------------
// 统一 CLI 调用辅助
// ---------------------------------------------------------------------------

/// 在工作目录执行本地 git CLI 命令（带 30 秒超时保护）。Windows 下禁用控制台弹窗。
pub fn run_git_cli<P: AsRef<Path>>(workdir: P, args: &[&str]) -> AppResult<SyncResult> {
    run_git_cli_with_timeout(workdir, args, LOCAL_GIT_CLI_TIMEOUT)
}

/// 在工作目录执行网络 git CLI 命令（带 120 秒超时保护）。
pub fn run_git_cli_network<P: AsRef<Path>>(workdir: P, args: &[&str]) -> AppResult<SyncResult> {
    run_git_cli_with_timeout(workdir, args, NETWORK_GIT_CLI_TIMEOUT)
}

/// 在工作目录执行 git CLI 命令并带超时终止保护（并发排空 stdout/stderr，防止管道写满死锁）。
pub fn run_git_cli_with_timeout<P: AsRef<Path>>(
    workdir: P,
    args: &[&str],
    timeout: Duration,
) -> AppResult<SyncResult> {
    crate::process::run_git(workdir.as_ref(), args, timeout)
}

// ---------------------------------------------------------------------------
// 分支管理
// ---------------------------------------------------------------------------

/// 读取所有分支（本地 + 远程）
pub fn list_branches(repo: &Repository) -> AppResult<Vec<BranchInfo>> {
    let mut result = Vec::new();

    let branches = repo.branches(None)?;
    for entry in branches {
        let (branch, branch_type) = entry?;
        let is_remote = branch_type == BranchType::Remote;
        let name = branch.name()?.unwrap_or("").to_string();

        let is_head = branch.is_head();

        let (target_oid, target_summary) = match branch.get().peel_to_commit() {
            Ok(c) => (c.id().to_string(), c.summary().unwrap_or("").to_string()),
            Err(_) => (String::new(), String::new()),
        };

        let mut upstream = None;
        let mut ahead = 0u32;
        let mut behind = 0u32;

        if !is_remote {
            if let Ok(up) = branch.upstream() {
                if let Ok(Some(u_name)) = up.name() {
                    upstream = Some(u_name.to_string());
                }
                if let (Some(local_target), Some(up_target)) =
                    (branch.get().target(), up.get().target())
                {
                    if let Ok((a, b)) = repo.graph_ahead_behind(local_target, up_target) {
                        ahead = a as u32;
                        behind = b as u32;
                    }
                }
            }
        }

        result.push(BranchInfo {
            name,
            is_head,
            is_remote,
            upstream,
            target_oid,
            target_summary,
            ahead,
            behind,
        });
    }

    // 排序：当前 HEAD 置顶，接着本地分支字母序，最后远程分支字母序
    result.sort_by(|a, b| {
        if a.is_head != b.is_head {
            return b.is_head.cmp(&a.is_head);
        }
        if a.is_remote != b.is_remote {
            return a.is_remote.cmp(&b.is_remote);
        }
        a.name.cmp(&b.name)
    });

    Ok(result)
}

/// 创建分支
pub fn create_branch(repo: &Repository, name: &str, target_oid: Option<&str>) -> AppResult<()> {
    let commit = if let Some(oid_str) = target_oid {
        let oid = Oid::from_str(oid_str.trim())?;
        repo.find_commit(oid)?
    } else {
        repo.head()?.peel_to_commit()?
    };

    repo.branch(name, &commit, false)?;
    Ok(())
}

/// 解析远程分支名，提取对应的 (remote_name, local_branch_name)
pub fn resolve_remote_branch(repo: &Repository, name: &str) -> Option<(String, String)> {
    let is_remote_branch = repo.find_branch(name, BranchType::Remote).is_ok();

    if let Ok(remotes) = repo.remotes() {
        for remote in remotes.iter().flatten() {
            let prefix = format!("{remote}/");
            if name.starts_with(&prefix) {
                let local_name = name[prefix.len()..].to_string();
                if !local_name.is_empty() {
                    return Some((remote.to_string(), local_name));
                }
            }
        }
    }

    if is_remote_branch {
        if let Some(pos) = name.find('/') {
            let remote = name[..pos].to_string();
            let local_name = name[pos + 1..].to_string();
            if !local_name.is_empty() {
                return Some((remote, local_name));
            }
        }
    }

    None
}

/// 切换分支 (checkout / switch)
pub fn checkout_branch(repo: &Repository, name: &str) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;

    // 若目标是远程分支（例如 "origin/feat/xxx"），自动检出或创建本地跟踪分支，
    // 确保切换后处于真实命名的本地分支，而不是 detached HEAD 状态
    if let Some((_remote, local_name)) = resolve_remote_branch(repo, name) {
        if repo.find_branch(&local_name, BranchType::Local).is_ok() {
            return run_git_cli(workdir, &["checkout", &local_name]);
        }
        return run_git_cli(workdir, &["checkout", "-b", &local_name, "--track", name]);
    }

    run_git_cli(workdir, &["checkout", name])
}

/// 解析本地分支对应的远程仓库与远程分支名，如 ("origin", "feature/login")
pub fn resolve_remote_branch_target(
    repo: &Repository,
    local_name: &str,
) -> AppResult<Option<(String, String)>> {
    // 1. 尝试从本地分支的 upstream 配置获取
    if let Ok(branch) = repo.find_branch(local_name, BranchType::Local) {
        if let Ok(upstream) = branch.upstream() {
            if let Ok(Some(up_name)) = upstream.name() {
                // upstream.name() 通常形如 "origin/feature/login"
                if let Some(slash_idx) = up_name.find('/') {
                    let remote = up_name[..slash_idx].to_string();
                    let remote_branch = up_name[slash_idx + 1..].to_string();
                    return Ok(Some((remote, remote_branch)));
                }
            }
        }
    }

    // 2. 若未配置 upstream，遍历所有配置的 remotes，检查是否存在同名的远程分支
    let remotes = repo.remotes()?;
    for remote in remotes.iter().flatten() {
        let remote_ref = format!("{}/{}", remote, local_name);
        if repo.find_branch(&remote_ref, BranchType::Remote).is_ok() {
            return Ok(Some((remote.to_string(), local_name.to_string())));
        }
    }

    // 3. 若只有一个远端（如 origin），默认解析为该远端
    if remotes.len() == 1 {
        if let Some(first_remote) = remotes.get(0) {
            return Ok(Some((first_remote.to_string(), local_name.to_string())));
        }
    }

    Ok(None)
}

/// 解析默认远程名称（若传参指定则用指定的；否则优先选择 origin；最后退化为第一个已配置远端）
pub fn resolve_default_remote(repo: &Repository, remote: Option<&str>) -> AppResult<String> {
    if let Some(r) = remote {
        let trimmed = r.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    let remotes = repo.remotes()?;
    for r in remotes.iter().flatten() {
        if r == "origin" {
            return Ok("origin".to_string());
        }
    }
    if let Some(first) = remotes.get(0) {
        return Ok(first.to_string());
    }
    Err(AppError::State(
        "当前仓库尚未配置任何远程仓库 (git remote)".into(),
    ))
}

/// 删除分支（可选同时删除对应远程分支）
pub fn delete_branch(
    repo: &Repository,
    name: &str,
    force: bool,
    delete_remote: bool,
) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;

    let remote_target = if delete_remote {
        match resolve_remote_branch_target(repo, name)? {
            Some(target) => Some(target),
            None => {
                return Err(AppError::State(format!(
                    "未检测到本地分支 '{}' 对应的远程分支，取消删除操作。",
                    name
                )));
            }
        }
    } else {
        None
    };

    // 1. 删除本地分支
    let flag = if force { "-D" } else { "-d" };
    let local_res = run_git_cli(workdir, &["branch", flag, name])?;

    // 2. 若勾选删除远程分支
    if let Some((remote_name, remote_branch_name)) = remote_target {
        match run_git_cli_network(
            workdir,
            &["push", &remote_name, "--delete", &remote_branch_name],
        ) {
            Ok(remote_res) => {
                let stdout = format!("{}\n{}", local_res.stdout, remote_res.stdout)
                    .trim()
                    .to_string();
                let stderr = format!("{}\n{}", local_res.stderr, remote_res.stderr)
                    .trim()
                    .to_string();
                Ok(SyncResult {
                    success: true,
                    stdout,
                    stderr,
                })
            }
            Err(err) => {
                // 远程删除失败时给出明确提示
                Err(AppError::State(format!(
                    "本地分支 '{}' 已删除，但删除远程分支 ({}/{}) 时失败: {}",
                    name, remote_name, remote_branch_name, err
                )))
            }
        }
    } else {
        Ok(local_res)
    }
}

/// 重命名分支
pub fn rename_branch(repo: &Repository, old_name: &str, new_name: &str) -> AppResult<()> {
    let mut branch = repo.find_branch(old_name, BranchType::Local)?;
    branch.rename(new_name, false)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 远程网络同步
// ---------------------------------------------------------------------------

/// 读取所有已配置的远程仓库
pub fn list_remotes(repo: &Repository) -> AppResult<Vec<RemoteInfo>> {
    let mut result = Vec::new();
    let remotes = repo.remotes()?;

    for name in remotes.iter().flatten() {
        if let Ok(r) = repo.find_remote(name) {
            result.push(RemoteInfo {
                name: name.to_string(),
                url: r.url().map(String::from),
                push_url: r.pushurl().map(String::from),
            });
        }
    }

    Ok(result)
}

/// Fetch 的远端范围与 prune 行为由调用方显式指定。
pub fn fetch(
    repo: &Repository,
    remote: Option<&str>,
    all: bool,
    prune: bool,
) -> AppResult<SyncResult> {
    if all && remote.is_some() {
        return Err(AppError::State("抓取全部远端时不能同时指定单个远端".into()));
    }
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    // 显式关闭未选择的选项，防止 fetch.all / fetch.prune 配置改变命令语义。
    let mut args = vec![
        "fetch",
        if all { "--all" } else { "--no-all" },
        if prune { "--prune" } else { "--no-prune" },
    ];
    if let Some(r) = remote {
        args.extend(["--", r]);
    }
    run_git_cli_network(workdir, &args)
}

/// Pull 远程更新并合并 (可选 rebase)
pub fn pull(
    repo: &Repository,
    remote: Option<&str>,
    branch: Option<&str>,
    rebase: bool,
) -> AppResult<SyncResult> {
    pull_with_strategy(
        repo,
        remote,
        branch,
        if rebase {
            crate::remote_sync::PullStrategy::Rebase
        } else {
            crate::remote_sync::PullStrategy::Merge
        },
    )
}

/// 整合策略由调用方显式给出，让「一键同步」与「单独 Pull」共用同一份实现。
pub fn pull_with_strategy(
    repo: &Repository,
    remote: Option<&str>,
    branch: Option<&str>,
    strategy: crate::remote_sync::PullStrategy,
) -> AppResult<SyncResult> {
    let defaults = crate::remote_sync::options(repo)?;
    let target = remote
        .map(str::to_owned)
        .or(defaults.pull_remote)
        .ok_or_else(|| AppError::State("请选择拉取远端".into()))?;
    let source = branch
        .map(str::to_owned)
        .or(defaults.pull_branch)
        .unwrap_or_else(|| {
            defaults
                .local
                .reference
                .trim_start_matches("refs/heads/")
                .into()
        });
    let plan = crate::remote_sync::prepare_pull(repo, &target, &source, strategy)?;
    let result = crate::remote_sync::apply_pull(repo, &plan)?;
    if !["up_to_date", "fast_forwarded", "merged", "rebased"].contains(&result.outcome.as_str()) {
        return Err(AppError::State(format!(
            "远端已获取，整合暂停：{}",
            result.error.unwrap_or(result.outcome)
        )));
    }
    Ok(SyncResult {
        success: true,
        stdout: result.stdout,
        stderr: String::new(),
    })
}

/// 撤销上一次提交 (保留暂存区与工作区，对应 VS Code 的 Git: Undo Last Commit / git reset --soft HEAD~1)
pub fn undo_commit(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["reset", "--soft", "HEAD~1"])
}

/// 同步变更 (Fetch -> Pull -> Push)，使用普通合并策略。
pub fn sync(repo: &Repository) -> AppResult<SyncResult> {
    sync_with(repo, crate::remote_sync::PullStrategy::Merge)
}

/// 同步变更 (Fetch -> Pull -> Push)，整合策略由调用方指定。
pub fn sync_with(repo: &Repository, strategy: crate::remote_sync::PullStrategy) -> AppResult<SyncResult> {
    let defaults = crate::remote_sync::options(repo)
        .map_err(|error| AppError::State(format!("同步在解析远端配置阶段停止：{error}")))?;
    if defaults.remotes.is_empty() {
        return Err(AppError::State(
            "尚未配置远程仓库，请先添加 remote 后再同步".into(),
        ));
    }

    // 同步**永远先 fetch**：即使当前分支还没有上游，也要让「远端不可达」在 fetch
    // 阶段就带着原始 git 错误暴露，而不是等到发布分支时抛出孤立的 ls-remote 报错。
    // 否则用户无从判断卡在同步的哪一步（regression test 正是守护这一点）。
    let fetch_result = fetch(
        repo,
        defaults
            .pull_remote
            .as_deref()
            .or(defaults.push_remote.as_deref()),
        false,
        true,
    )
    .map_err(|error| AppError::State(format!("同步在 fetch 阶段停止：{error}")))?;

    // 还没有上游：同步的含义就是「把这个分支发布出去」。
    if !defaults.has_upstream {
        let publish_result = publish_branch(repo, defaults.push_remote.as_deref())
            .map_err(|error| AppError::State(format!("fetch 已完成；同步在发布分支阶段停止：{error}")))?;
        return Ok(SyncResult {
            success: true,
            stdout: format!("{}\n{}", fetch_result.stdout, publish_result.stdout)
                .trim()
                .to_string(),
            stderr: String::new(),
        });
    }

    let pull_result = pull_with_strategy(
        repo,
        defaults.pull_remote.as_deref(),
        defaults.pull_branch.as_deref(),
        strategy,
    )
    .map_err(|error| AppError::State(format!("同步在 Fetch/整合阶段停止：{error}")))?;
    let push_result = push(
        repo,
        defaults.push_remote.as_deref(),
        defaults.push_branch.as_deref(),
        false,
        false,
    )
    .map_err(|error| AppError::State(format!("Fetch/整合已完成，同步在 Push 阶段停止：{error}")))?;
    Ok(SyncResult {
        success: true,
        stdout: format!(
            "{}\n{}\n{}",
            fetch_result.stdout, pull_result.stdout, push_result.stdout
        )
        .trim()
        .to_string(),
        stderr: String::new(),
    })
}

/// 放弃所有未暂存的修改 (git checkout -- .)
pub fn discard_all_unstaged(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["checkout", "--", "."])
        .or_else(|_| run_git_cli(workdir, &["restore", "."]))
}

/// 取消所有已暂存的修改 (git restore --staged .)
pub fn unstage_all(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["restore", "--staged", "."])
        .or_else(|_| run_git_cli(workdir, &["reset", "HEAD", "--", "."]))
        .or_else(|_| run_git_cli(workdir, &["reset"]))
}

pub fn discard_all_changes(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let reset_res = run_git_cli(workdir, &["reset", "--hard", "HEAD"])
        .or_else(|_| run_git_cli(workdir, &["restore", "."]))
        .or_else(|_| run_git_cli(workdir, &["checkout", "--", "."]))?;
    let clean_res = run_git_cli(workdir, &["clean", "-fd"])?;
    Ok(SyncResult {
        success: true,
        stdout: format!("{}\n{}", reset_res.stdout, clean_res.stdout)
            .trim()
            .to_string(),
        stderr: format!("{}\n{}", reset_res.stderr, clean_res.stderr)
            .trim()
            .to_string(),
    })
}

/// 清理所有未跟踪文件 (git clean -fd)
pub fn clean_untracked(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["clean", "-fd"])
}

/// 中止当前正在进行的合并 (git merge --abort)
pub fn abort_merge(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["merge", "--abort"])
}

/// 中止当前正在进行的变基 (git rebase --abort)
pub fn abort_rebase(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["rebase", "--abort"])
}

/// 中止当前正在进行的拣选 (git cherry-pick --abort)
pub fn abort_cherry_pick(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["cherry-pick", "--abort"])
}

/// Push 本地提交到远端
pub fn needs_publish(repo: &Repository) -> bool {
    if repo.head_detached().unwrap_or(false) {
        return false;
    }
    let Ok(head) = repo.head() else {
        return true;
    };
    let Some(name) = head.shorthand() else {
        return true;
    };
    let Ok(upstream) = repo
        .find_branch(name, BranchType::Local)
        .and_then(|branch| branch.upstream())
    else {
        return true;
    };
    upstream.get().name().is_none()
}

pub fn push(
    repo: &Repository,
    remote: Option<&str>,
    branch: Option<&str>,
    set_upstream: bool,
    force: bool,
) -> AppResult<SyncResult> {
    let defaults = crate::remote_sync::options(repo)?;
    let target = remote
        .map(str::to_owned)
        .or_else(|| defaults.push_remote.clone())
        .ok_or_else(|| AppError::State("请选择推送远端".into()))?;
    let requested_branch = branch.map(str::to_owned);
    // Git 无法解析 push 目标（push.default=simple 且上游与本地分支不同名）时，
    // 按当前分支同名远端分支发布，并在成功后把上游指向该分支，保证状态栏与推送结果一致。
    let auto_publish = requested_branch.is_none() && defaults.push_branch.is_none();
    let branch = requested_branch
        .or_else(|| defaults.push_branch.clone())
        .unwrap_or_else(|| {
            defaults
                .local
                .reference
                .trim_start_matches("refs/heads/")
                .to_owned()
        });
    let mode = if force {
        crate::remote_sync::PushMode::Force
    } else {
        crate::remote_sync::PushMode::Normal
    };
    let plan = crate::remote_sync::prepare_push(
        repo,
        &target,
        &branch,
        mode,
        set_upstream || !defaults.has_upstream || auto_publish,
    )?;
    push_sync_result(crate::remote_sync::apply_push(repo, &plan)?)
}

// ---------------------------------------------------------------------------
// 工作区储藏 (Stash)
// ---------------------------------------------------------------------------

/// 读取仓库中的所有 Stash
pub fn list_stashes(repo: &mut Repository) -> AppResult<Vec<StashInfo>> {
    let mut raw_stashes = Vec::new();

    repo.stash_foreach(|index, name, oid| {
        raw_stashes.push((index, name.to_string(), *oid));
        true
    })?;

    let mut list = Vec::with_capacity(raw_stashes.len());
    for (index, name, oid) in raw_stashes {
        let (summary, timestamp) = if let Ok(c) = repo.find_commit(oid) {
            (c.summary().unwrap_or("").to_string(), c.time().seconds())
        } else {
            (name.clone(), 0)
        };

        list.push(StashInfo {
            index,
            name,
            message: summary,
            oid: oid.to_string(),
            timestamp,
        });
    }

    Ok(list)
}

/// 保存工作区变更到 Stash
pub fn stash_save(
    repo: &Repository,
    message: Option<&str>,
    include_untracked: bool,
    keep_index: bool,
) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("-u");
    }
    if keep_index {
        args.push("--keep-index");
    }
    if let Some(m) = message {
        if !m.trim().is_empty() {
            args.push("-m");
            args.push(m);
        }
    }
    run_git_cli(workdir, &args)
}

/// 弹出并删除指定的 Stash (Pop)
pub fn stash_pop(repo: &Repository, index: usize) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let spec = format!("stash@{{{index}}}");
    run_git_cli(workdir, &["stash", "pop", &spec])
}

/// 应用指定的 Stash 但保留记录 (Apply)
pub fn stash_apply(repo: &Repository, index: usize) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let spec = format!("stash@{{{index}}}");
    run_git_cli(workdir, &["stash", "apply", &spec])
}

/// 丢弃指定的 Stash (Drop)
pub fn stash_drop(repo: &Repository, index: usize) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let spec = format!("stash@{{{index}}}");
    run_git_cli(workdir, &["stash", "drop", &spec])
}

/// 清空所有 Stash 储藏记录 (Clear)
pub fn stash_clear(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["stash", "clear"])
}

/// 基于指定的 Stash 创建并切换到新分支 (Branch from Stash)
pub fn stash_branch(repo: &Repository, branch_name: &str, index: usize) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let spec = format!("stash@{{{index}}}");
    run_git_cli(workdir, &["stash", "branch", branch_name, &spec])
}

// ---------------------------------------------------------------------------
// 标签管理 (Tags)
// ---------------------------------------------------------------------------

/// 读取所有标签信息
pub fn list_tags(repo: &Repository) -> AppResult<Vec<TagInfo>> {
    let mut result = Vec::new();
    let tag_names = repo.tag_names(None)?;

    for name in tag_names.iter().flatten() {
        if let Ok(reference) = repo.resolve_reference_from_short_name(name) {
            let (target_oid, target_summary) = match reference.peel_to_commit() {
                Ok(c) => (c.id().to_string(), c.summary().unwrap_or("").to_string()),
                Err(_) => (String::new(), String::new()),
            };

            let (message, tagger, timestamp) = if let Some(tag_obj) = reference
                .peel(ObjectType::Tag)
                .ok()
                .and_then(|o| o.into_tag().ok())
            {
                (
                    tag_obj.message().map(|m| m.trim().to_string()),
                    tag_obj.tagger().map(|t| t.name().unwrap_or("").to_string()),
                    tag_obj.tagger().map(|t| t.when().seconds()),
                )
            } else {
                (None, None, None)
            };

            result.push(TagInfo {
                name: name.to_string(),
                target_oid,
                target_summary,
                message,
                tagger,
                timestamp,
            });
        }
    }

    result.sort_by(|a, b| b.timestamp.unwrap_or(0).cmp(&a.timestamp.unwrap_or(0)));
    Ok(result)
}

/// 创建标签（轻量标签或附注标签，支持 force 覆盖及 push_remote 自动推送到远端）
pub fn create_tag(
    repo: &Repository,
    name: &str,
    target_oid: Option<&str>,
    message: Option<&str>,
    force: bool,
    push_remote: bool,
) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let obj = if let Some(oid_str) = target_oid {
        let oid = Oid::from_str(oid_str.trim())?;
        repo.find_object(oid, None)?
    } else {
        repo.head()?.peel(ObjectType::Commit)?
    };

    if let Some(msg) = message {
        if !msg.trim().is_empty() {
            let sig = repo.signature()?;
            repo.tag(name, &obj, &sig, msg.trim(), force)?;
        } else {
            repo.tag_lightweight(name, &obj, force)?;
        }
    } else {
        repo.tag_lightweight(name, &obj, force)?;
    }

    if push_remote {
        let remote_name = resolve_default_remote(repo, None)?;
        let mut args = vec!["push", &remote_name];
        if force {
            args.push("-f");
        }
        args.push(name);
        run_git_cli_network(workdir, &args)
    } else {
        Ok(SyncResult {
            success: true,
            stdout: format!("Created tag '{}'", name),
            stderr: String::new(),
        })
    }
}

/// 删除标签（可选同时删除远程标签）
pub fn delete_tag(
    repo: &Repository,
    name: &str,
    delete_remote: bool,
    remote: Option<&str>,
) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    // 1. 删除本地标签
    repo.tag_delete(name)?;

    // 2. 若勾选删除远程标签
    if delete_remote {
        let remote_name = resolve_default_remote(repo, remote)?;
        match run_git_cli_network(workdir, &["push", &remote_name, "--delete", name]) {
            Ok(res) => Ok(res),
            Err(err) => Err(AppError::State(format!(
                "本地标签 '{}' 已成功删除，但删除远程标签时失败: {}",
                name, err
            ))),
        }
    } else {
        Ok(SyncResult {
            success: true,
            stdout: format!("Deleted local tag '{}'", name),
            stderr: String::new(),
        })
    }
}

/// 推送指定标签到远端
pub fn push_tag(repo: &Repository, name: &str, remote: Option<&str>) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let remote_name = resolve_default_remote(repo, remote)?;
    run_git_cli_network(workdir, &["push", &remote_name, name])
}

/// 推送所有本地标签到远端 (git push <remote> --tags)
pub fn push_all_tags(repo: &Repository, remote: Option<&str>) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let remote_name = resolve_default_remote(repo, remote)?;
    run_git_cli_network(workdir, &["push", &remote_name, "--tags"])
}

/// 检出标签 (进入分离头指针状态)
pub fn checkout_tag(repo: &Repository, name: &str) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    run_git_cli(workdir, &["checkout", name])
}

pub fn repository_operation(repo: &Repository) -> Option<String> {
    use git2::RepositoryState::*;
    match repo.state() {
        Clean => None,
        Merge => Some("merge"),
        Rebase | RebaseInteractive | RebaseMerge | ApplyMailboxOrRebase | ApplyMailbox => {
            Some("rebase")
        }
        CherryPick | CherryPickSequence => Some("cherry_pick"),
        Revert | RevertSequence => Some("revert"),
        Bisect => Some("bisect"),
    }
    .map(str::to_owned)
}

pub fn continue_operation(repo: &Repository) -> AppResult<SyncResult> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    if repo.index()?.has_conflicts() {
        return Err(AppError::State("请先解决并暂存所有冲突文件".into()));
    }
    match repository_operation(repo).as_deref() {
        Some("merge") => run_git_cli(workdir, &["commit", "--no-edit"]),
        Some("rebase") => run_git_cli(workdir, &["rebase", "--continue"]),
        Some("cherry_pick") => run_git_cli(workdir, &["cherry-pick", "--continue"]),
        Some("revert") => run_git_cli(workdir, &["revert", "--continue"]),
        _ => Err(AppError::State("当前没有可以继续的 Git 操作".into())),
    }
}

pub fn abort_operation(repo: &Repository) -> AppResult<SyncResult> {
    let command = match repository_operation(repo).as_deref() {
        Some("merge") => "merge",
        Some("rebase") => "rebase",
        Some("cherry_pick") => "cherry-pick",
        Some("revert") => "revert",
        _ => return Err(AppError::State("当前没有可以中止的 Git 操作".into())),
    };
    run_git_cli(
        repo.workdir().ok_or(AppError::NoRepo)?,
        &[command, "--abort"],
    )
}

pub fn publish_branch(repo: &Repository, remote: Option<&str>) -> AppResult<SyncResult> {
    if repo.head_detached()? {
        return Err(AppError::State(
            "当前处于 detached HEAD，请先创建或切换本地分支".into(),
        ));
    }
    let head = repo
        .head()
        .map_err(|_| AppError::State("请先创建第一个提交，再发布分支".into()))?;
    let branch = head
        .shorthand()
        .ok_or_else(|| AppError::State("没有可发布的本地分支".into()))?;
    let remotes = repo.remotes()?;
    let target = match remote {
        Some(remote) => remote.to_string(),
        None if remotes.len() == 1 => remotes.get(0).unwrap().to_string(),
        None if remotes.is_empty() => {
            return Err(AppError::State(
                "尚未配置远程仓库，请先添加 remote 后再发布分支".into(),
            ));
        }
        None => return Err(AppError::State("存在多个远程仓库，请选择发布目标".into())),
    };
    repo.find_remote(&target)?;
    let plan = crate::remote_sync::prepare_push(
        repo,
        &target,
        branch,
        crate::remote_sync::PushMode::Normal,
        true,
    )?;
    push_sync_result(crate::remote_sync::apply_push(repo, &plan)?)
}

fn push_sync_result(result: crate::remote_sync::PushResult) -> AppResult<SyncResult> {
    if result.outcome != "pushed" {
        return Err(AppError::State(format!(
            "{}：{} {}",
            result.outcome,
            result.stdout,
            result.error.unwrap_or_default()
        )));
    }
    if let Some(error) = result.local_error {
        return Err(AppError::State(format!(
            "远端推送已成功，本地更新失败：{error}"
        )));
    }
    Ok(SyncResult {
        success: true,
        stdout: result.stdout,
        stderr: String::new(),
    })
}
