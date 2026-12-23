//! Commit history readers, snapshots and statistics.
use git2::{Oid, Repository};
mod file;
mod paging;
mod snapshot;
pub use file::{FileBlameHunk, FileHistoryPage, read_file_blame, read_file_history};
pub use snapshot::{CommitTreeEntry, read_commit_file_preview, read_commit_tree};
mod statistics;
mod statistics_jobs;
pub(crate) use statistics::commit_statistics;
pub(crate) use statistics::{StatisticsProgress, stream_statistics};
pub(crate) use statistics_jobs::StatisticsJobs;

pub(crate) fn close_readers(workspace: &str) {
    if let Ok(repo) = Repository::open(workspace) {
        paging::close_readers(repo.path());
    }
}

#[cfg(test)]
pub(crate) fn visited_commits(repo: &Repository) -> usize {
    paging::visited(repo)
}

use std::collections::{HashMap, HashSet};

use crate::error::{AppError, AppResult};
use crate::model::{
    CommitDetail, CommitPage, CommitRef, FilePair, FileStatus, HistoryCommit, MAX_PREVIEW_BYTES,
    RefKind,
};

/// 构造列表行，供普通分页与全历史筛选分页共用。
pub(super) fn build_history_commit(
    commit: &git2::Commit<'_>,
    oid_str: String,
    parents: Vec<String>,
    ref_map: &HashMap<String, Vec<CommitRef>>,
    head_oid: Option<&str>,
) -> HistoryCommit {
    let short = commit
        .as_object()
        .short_id()
        .map(|b| b.as_str().unwrap_or("").to_string())
        .unwrap_or_else(|_| oid_str.chars().take(7).collect());

    let refs = ref_map.get(&oid_str).cloned().unwrap_or_default();
    let is_head = head_oid == Some(oid_str.as_str());

    HistoryCommit {
        oid: oid_str,
        short_oid: short,
        summary: commit.summary().unwrap_or("").to_string(),
        author_name: commit.author().name().unwrap_or("(unknown)").to_string(),
        author_email: commit.author().email().unwrap_or("").to_string(),
        timestamp: commit.time().seconds(),
        parents,
        refs,
        is_head,
    }
}

/// 判定提交是否命中关键词（大小写不敏感：支持完整/短 SHA、提交标题与正文、作者名/邮箱、分支与标签引用）。
fn commit_matches_query(
    commit: &git2::Commit<'_>,
    oid_str: &str,
    refs: &[CommitRef],
    q_lower: &str,
) -> bool {
    if oid_str.contains(q_lower) {
        return true;
    }
    if let Some(msg) = commit.message() {
        if msg.to_lowercase().contains(q_lower) {
            return true;
        }
    } else if let Some(summary) = commit.summary() {
        if summary.to_lowercase().contains(q_lower) {
            return true;
        }
    }
    let author = commit.author();
    if let Some(name) = author.name() {
        if name.to_lowercase().contains(q_lower) {
            return true;
        }
    }
    if let Some(email) = author.email() {
        if email.to_lowercase().contains(q_lower) {
            return true;
        }
    }
    refs.iter().any(|r| r.name.to_lowercase().contains(q_lower))
}

/// 读取提交历史（分页 + 可选分支范围与关键词全历史过滤）。
///
/// - `limit`：本页最多返回多少条
/// - `skip`：跳过多少条（滚动加载时分页）
/// - `branch`：过滤分支范围：`None` 或 `"HEAD"` 表示当前分支；`"__ALL__"` 表示所有本地与远程分支；其余视为具体分支名
/// - `query`：筛选关键词；非空时流式扫描分支范围内的全部历史并在匹配 `skip + limit + 1` 条后提前返回分页结果（单列紧凑时间线，避免孤立父节点炸裂泳道）
///
/// 使用 `Sort::TOPOLOGICAL | Sort::TIME`：拓扑序保证「子一定在父之前」，
/// 这是泳道算法的前提；TIME 作为同一拓扑层的次级排序，让图更符合直觉。
#[cfg_attr(not(test), allow(dead_code))]
pub fn read_history(
    repo: &Repository,
    limit: usize,
    skip: usize,
    branch: Option<&str>,
    query: Option<&str>,
) -> AppResult<CommitPage> {
    read_history_cancellable(repo, limit, skip, branch, query, || false)
}

/// 读取提交历史（支持外部分支取消回调，当用户继续输入筛选词或切换分支时提前终止旧 revwalk）。
pub fn read_history_cancellable<F>(
    repo: &Repository,
    limit: usize,
    skip: usize,
    branch: Option<&str>,
    query: Option<&str>,
    mut should_cancel: F,
) -> AppResult<CommitPage>
where
    F: FnMut() -> bool,
{
    paging::read_page(repo, limit, skip, branch, query, &mut should_cancel)
}

/// 建立 oid -> 引用列表 的映射，用于在提交上标注分支/标签。
fn build_ref_map(repo: &Repository) -> AppResult<HashMap<String, Vec<CommitRef>>> {
    let mut map: HashMap<String, Vec<CommitRef>> = HashMap::new();

    let head_target = repo.head().ok().and_then(|h| h.target());

    // 本地分支
    if let Ok(branches) = repo.branches(Some(git2::BranchType::Local)) {
        for entry in branches.flatten() {
            let (branch, _) = entry;
            if let Some(oid) = branch.get().target() {
                let name = branch
                    .name()
                    .ok()
                    .flatten()
                    .unwrap_or("(unnamed)")
                    .to_string();
                let is_head = head_target == Some(oid) && branch.is_head();
                map.entry(oid.to_string()).or_default().push(CommitRef {
                    kind: RefKind::LocalBranch,
                    name,
                    is_head,
                });
            }
        }
    }

    // 远程分支
    if let Ok(branches) = repo.branches(Some(git2::BranchType::Remote)) {
        for entry in branches.flatten() {
            let (branch, _) = entry;
            if let Some(oid) = branch.get().target() {
                let name = branch
                    .name()
                    .ok()
                    .flatten()
                    .unwrap_or("(unnamed)")
                    .to_string();
                map.entry(oid.to_string()).or_default().push(CommitRef {
                    kind: RefKind::RemoteBranch,
                    name,
                    is_head: false,
                });
            }
        }
    }

    // 标签
    if let Ok(tags) = repo.tag_names(None) {
        for tag in tags.iter().flatten() {
            if let Ok(reference) = repo.find_reference(&format!("refs/tags/{tag}")) {
                // 标签可能指向 commit 也可能是 annotated tag，统一 peel 到 commit
                if let Ok(commit) = reference.peel_to_commit() {
                    map.entry(commit.id().to_string())
                        .or_default()
                        .push(CommitRef {
                            kind: RefKind::Tag,
                            name: tag.to_string(),
                            is_head: false,
                        });
                }
            }
        }
    }

    Ok(map)
}

// ---------------------------------------------------------------------------
// 提交详情
// ---------------------------------------------------------------------------

/// 收集两棵树之间的变更文件及逐文件增删统计。
///
/// `old_tree == None` 表示与空树比较；`find_renames` 只在同一组已知文件前后
/// 之间开启，避免把 Stash 的未跟踪文件误配成已跟踪文件的迁移。
fn collect_changed_files(
    repo: &Repository,
    old_tree: Option<&git2::Tree<'_>>,
    new_tree: &git2::Tree<'_>,
    find_renames: bool,
) -> AppResult<Vec<crate::model::ChangedFile>> {
    let mut opts = git2::DiffOptions::new();
    opts.include_typechange(true);

    let mut diff = repo.diff_tree_to_tree(old_tree, Some(new_tree), Some(&mut opts))?;

    if find_renames {
        // 开启 rename 检测，避免重命名被拆成删除 + 新增
        let mut find = git2::DiffFindOptions::new();
        find.renames(true).rename_threshold(50);
        let _ = diff.find_similar(Some(&mut find));
    }

    let mut files = Vec::new();
    for (idx, delta) in diff.deltas().enumerate() {
        let status = match delta.status() {
            git2::Delta::Added => crate::model::FileStatus::Added,
            git2::Delta::Deleted => crate::model::FileStatus::Deleted,
            git2::Delta::Modified => crate::model::FileStatus::Modified,
            git2::Delta::Renamed => crate::model::FileStatus::Renamed,
            git2::Delta::Copied => crate::model::FileStatus::Added,
            git2::Delta::Typechange => crate::model::FileStatus::TypeChange,
            _ => crate::model::FileStatus::Modified,
        };

        let path = delta
            .new_file()
            .path()
            .or_else(|| delta.old_file().path())
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();

        let old_path = delta
            .old_file()
            .path()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .filter(|p| *p != path);

        // 二进制标记在补丁生成后才完整；只看 delta 会漏掉体积很小的含 NUL 文件。
        let patch = git2::Patch::from_diff(&diff, idx).ok().flatten();
        let binary = delta.new_file().is_binary()
            || delta.old_file().is_binary()
            || patch.as_ref().is_some_and(|patch| {
                patch.delta().new_file().is_binary() || patch.delta().old_file().is_binary()
            });
        let (add, del) = patch
            .as_ref()
            .and_then(|patch| patch.line_stats().ok())
            .map(|(_, additions, deletions)| (additions as u32, deletions as u32))
            .unwrap_or((0, 0));

        files.push(crate::model::ChangedFile {
            path,
            old_path: if status == crate::model::FileStatus::Renamed
                || status == crate::model::FileStatus::Deleted
            {
                old_path
            } else {
                None
            },
            status,
            // 提交历史里的变更是「已提交」的，归入 staged 语义
            area: crate::model::StageArea::Staged,
            additions: add,
            deletions: del,
            binary,
            conflict_count: 0,
        });
    }
    Ok(files)
}

fn build_commit_detail(
    commit: &git2::Commit<'_>,
    oid: &str,
    files: Vec<crate::model::ChangedFile>,
) -> CommitDetail {
    let total_add = files.iter().map(|file| file.additions).sum();
    let total_del = files.iter().map(|file| file.deletions).sum();
    let short = commit
        .as_object()
        .short_id()
        .map(|b| b.as_str().unwrap_or("").to_string())
        .unwrap_or_else(|_| oid.chars().take(7).collect());

    let author = commit.author();

    CommitDetail {
        oid: oid.to_string(),
        short_oid: short,
        message: commit.message().unwrap_or("").to_string(),
        summary: commit.summary().unwrap_or("").to_string(),
        author_name: author.name().unwrap_or("(unknown)").to_string(),
        author_email: author.email().unwrap_or("").to_string(),
        timestamp: commit.time().seconds(),
        parents: commit.parent_ids().map(|p| p.to_string()).collect(),
        file_count: files.len(),
        files,
        additions: total_add,
        deletions: total_del,
    }
}

/// 读取单个提交的详情（含变更文件列表与统计）。
///
/// 变更文件通过「第一父提交 tree → 本提交 tree」的 diff 得出；
/// 根提交则与空 tree 比较（即所有文件都是新增）。
pub fn read_commit_detail(repo: &Repository, oid: &str) -> AppResult<CommitDetail> {
    let oid = Oid::from_str(oid)
        .map_err(|_| crate::error::AppError::State(format!("invalid commit oid: {oid}")))?;
    let commit = repo.find_commit(oid)?;

    let new_tree = commit.tree()?;
    let parent_tree = match commit.parent_count() {
        0 => None,
        _ => Some(commit.parent(0)?.tree()?),
    };
    let files = collect_changed_files(repo, parent_tree.as_ref(), &new_tree, true)?;
    Ok(build_commit_detail(&commit, &oid.to_string(), files))
}

/// 只接受当前 Stash 栈中的提交，防止把普通多父合并提交当成储藏读取。
fn find_stash_commit<'repo>(
    repo: &'repo Repository,
    oid: &str,
) -> AppResult<git2::Commit<'repo>> {
    let oid = Oid::from_str(oid)
        .map_err(|_| crate::error::AppError::State(format!("invalid stash oid: {oid}")))?;
    let reflog = repo.reflog("refs/stash")?;
    if !reflog.iter().any(|entry| entry.id_new() == oid) {
        return Err(crate::error::AppError::State(
            "该 Stash 储藏记录已不存在，请刷新储藏列表".into(),
        ));
    }
    repo.find_commit(oid).map_err(Into::into)
}

/// 收集 Stash 的完整文件范围：已跟踪改动 + 随 `git stash push -u`
/// 保存在第三父提交里的未跟踪文件。后者不在 Stash 主提交树中，必须单独比较空树。
fn collect_stash_files(
    repo: &Repository,
    commit: &git2::Commit<'_>,
) -> AppResult<Vec<crate::model::ChangedFile>> {
    let base_tree = commit.parent(0)?.tree()?;
    let tracked_tree = commit.tree()?;
    let mut files = collect_changed_files(repo, Some(&base_tree), &tracked_tree, true)?;

    if commit.parent_count() > 2 {
        let untracked_tree = commit.parent(2)?.tree()?;
        let mut seen: HashSet<String> = files.iter().map(|file| file.path.clone()).collect();
        for file in collect_changed_files(repo, None, &untracked_tree, false)? {
            if seen.insert(file.path.clone()) {
                files.push(file);
            }
        }
    }

    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(files)
}

/// 读取 Stash 详情。列表同时包含已跟踪变更和储藏进去的未跟踪新增文件。
pub fn read_stash_detail(repo: &Repository, oid: &str) -> AppResult<CommitDetail> {
    let commit = find_stash_commit(repo, oid)?;
    let files = collect_stash_files(repo, &commit)?;
    Ok(build_commit_detail(&commit, &commit.id().to_string(), files))
}

/// 读取「某个提交中某个文件」的 diff，用于点击提交里的文件时预览。
pub fn read_commit_file_diff(
    repo: &Repository,
    commit_oid: &str,
    path: &str,
) -> AppResult<crate::model::FileDiff> {
    let oid = Oid::from_str(commit_oid)
        .map_err(|_| crate::error::AppError::State(format!("invalid commit oid: {commit_oid}")))?;
    let commit = repo.find_commit(oid)?;
    let new_tree = commit.tree()?;
    let parent_tree = match commit.parent_count() {
        0 => None,
        _ => Some(commit.parent(0)?.tree()?),
    };

    // 复用 git.rs 里的 patch 解析，但 diff 源改为两棵树
    crate::git::read_tree_diff_file(repo, parent_tree.as_ref(), &new_tree, path)
}

/// 读取某个提交中单个文件的「修改前 / 修改后」完整内容。
///
/// 用于 VS Code 式全文对比。要点：
/// - 修改前内容取自**第一父提交**的 tree；根提交没有父，`old_exists = false`
/// - 修改后内容取自**本提交**的 tree；文件被删除时 `new_exists = false`
/// - 二进制或超大文件不返回全文（避免 WebView 卡死），只保留 hunks
fn read_tree_file_pair(
    repo: &Repository,
    parent_tree: Option<&git2::Tree<'_>>,
    new_tree: &git2::Tree<'_>,
    path: &str,
) -> AppResult<FilePair> {
    let normalized = path.replace('\\', "/");

    // 先拿 diff，既用于 hunks，也用于确定真实路径（重命名场景）
    let diff = crate::git::read_tree_diff_file(repo, parent_tree, new_tree, &normalized)?;
    if diff.truncated {
        return Ok(crate::git::empty_pair(diff));
    }

    let old_path = diff.old_path.clone();
    let new_path = diff.path.clone();

    // 取两侧内容
    let old_blob = parent_tree
        .and_then(|t| read_blob_at(repo, t, old_path.as_deref().unwrap_or(&new_path)));
    let new_blob = if diff.status == FileStatus::Deleted {
        None
    } else {
        read_blob_at(repo, new_tree, &new_path)
    };

    // 二进制判定优先用 diff 的结论，其次看 blob
    let binary = diff.binary
        || old_blob.as_ref().map(|b| b.is_binary()).unwrap_or(false)
        || new_blob.as_ref().map(|b| b.is_binary()).unwrap_or(false);

    // 超大保护
    let too_big = old_blob
        .as_ref()
        .map(|b| b.size() > MAX_PREVIEW_BYTES)
        .unwrap_or(false)
        || new_blob
            .as_ref()
            .map(|b| b.size() > MAX_PREVIEW_BYTES)
            .unwrap_or(false);

    let truncated = too_big;
    let (old_content, new_content) = if binary || too_big {
        (String::new(), String::new())
    } else {
        (
            old_blob
                .as_ref()
                .map(|b| String::from_utf8_lossy(b.content()).to_string())
                .unwrap_or_default(),
            new_blob
                .as_ref()
                .map(|b| String::from_utf8_lossy(b.content()).to_string())
                .unwrap_or_default(),
        )
    };

    Ok(FilePair {
        version_token: None,
        path: new_path,
        old_path,
        status: diff.status,
        old_exists: old_blob.is_some(),
        new_exists: new_blob.is_some() && diff.status != FileStatus::Deleted,
        binary,
        truncated,
        hunks: diff.hunks,
        additions: diff.additions,
        deletions: diff.deletions,
        old_content,
        new_content,
        conflict_blocks: Vec::new(),
        conflict_working_content: None,
    })
}

pub fn read_file_pair(repo: &Repository, commit_oid: &str, path: &str) -> AppResult<FilePair> {
    let oid = Oid::from_str(commit_oid)
        .map_err(|_| AppError::State(format!("invalid commit oid: {commit_oid}")))?;
    let commit = repo.find_commit(oid)?;
    let new_tree = commit.tree()?;
    let parent_tree = match commit.parent_count() {
        0 => None,
        _ => Some(commit.parent(0)?.tree()?),
    };
    read_tree_file_pair(repo, parent_tree.as_ref(), &new_tree, path)
}

fn tree_has_blob(tree: &git2::Tree<'_>, path: &str) -> bool {
    tree.get_path(std::path::Path::new(path))
        .is_ok_and(|entry| entry.kind() == Some(git2::ObjectType::Blob))
}

/// 读取 Stash 中单个文件的完整前后内容。
///
/// 已跟踪文件仍比较第一父提交与 Stash 提交树；未跟踪新增文件只存在于第三父
/// 提交的树中，因此旧侧视为不存在，新侧直接读取该树的 blob。
pub fn read_stash_file_pair(repo: &Repository, stash_oid: &str, path: &str) -> AppResult<FilePair> {
    let commit = find_stash_commit(repo, stash_oid)?;
    let normalized = path.replace('\\', "/");
    let base_tree = commit.parent(0)?.tree()?;
    let tracked_tree = commit.tree()?;

    if tree_has_blob(&tracked_tree, &normalized) || tree_has_blob(&base_tree, &normalized) {
        return read_tree_file_pair(repo, Some(&base_tree), &tracked_tree, &normalized);
    }

    if commit.parent_count() > 2 {
        let untracked_tree = commit.parent(2)?.tree()?;
        if tree_has_blob(&untracked_tree, &normalized) {
            return read_tree_file_pair(repo, None, &untracked_tree, &normalized);
        }
    }

    Err(AppError::State(format!(
        "文件 {normalized} 不在此 Stash 储藏中"
    )))
}

/// Compare one file as it exists in any two commits.
pub fn read_versions_file_pair(
    repo: &Repository,
    old_oid: &str,
    old_path: &str,
    new_oid: &str,
    new_path: &str,
) -> AppResult<FilePair> {
    let old_commit = repo.find_commit(Oid::from_str(old_oid).map_err(|_| AppError::State(format!("invalid commit oid: {old_oid}")))?)?;
    let new_commit = repo.find_commit(Oid::from_str(new_oid).map_err(|_| AppError::State(format!("invalid commit oid: {new_oid}")))?)?;
    let old_tree = old_commit.tree()?;
    let new_tree = new_commit.tree()?;
    let diff = crate::git::read_tree_diff_file(repo, Some(&old_tree), &new_tree, new_path)?;
    if diff.truncated { return Ok(crate::git::empty_pair(diff)); }
    let actual_old_path = diff.old_path.as_deref().unwrap_or(old_path);
    let old_blob = read_blob_at(repo, &old_tree, actual_old_path);
    let new_blob = read_blob_at(repo, &new_tree, new_path);
    let binary = diff.binary || old_blob.as_ref().is_some_and(|b| b.is_binary()) || new_blob.as_ref().is_some_and(|b| b.is_binary());
    let oversized = old_blob.as_ref().is_some_and(|b| b.size() > MAX_PREVIEW_BYTES) || new_blob.as_ref().is_some_and(|b| b.size() > MAX_PREVIEW_BYTES);
    let (old_content, new_content) = if binary || oversized { (String::new(), String::new()) } else {
        (old_blob.as_ref().map(|b| String::from_utf8_lossy(b.content()).to_string()).unwrap_or_default(),
         new_blob.as_ref().map(|b| String::from_utf8_lossy(b.content()).to_string()).unwrap_or_default())
    };
    Ok(FilePair { version_token: None, path: new_path.to_owned(), old_path: (actual_old_path != new_path).then(|| actual_old_path.to_owned()),
        status: diff.status, old_exists: old_blob.is_some(), new_exists: new_blob.is_some(), binary, truncated: oversized, hunks: diff.hunks,
        additions: diff.additions, deletions: diff.deletions, old_content, new_content, conflict_blocks: Vec::new(), conflict_working_content: None })
}

/// 在指定 tree 中按路径取 blob；路径不存在则返回 None。
fn read_blob_at<'repo>(
    repo: &'repo Repository,
    tree: &git2::Tree<'_>,
    path: &str,
) -> Option<git2::Blob<'repo>> {
    let entry = tree.get_path(std::path::Path::new(path)).ok()?;
    // 只处理文件，跳过目录与子模块
    if entry.kind() != Some(git2::ObjectType::Blob) {
        return None;
    }
    repo.find_blob(entry.id()).ok()
}
