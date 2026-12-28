//! git2 接入层：仓库状态、diff 解析、hunk 级操作、提交。
//!
//! 设计要点：
//! - 高频只读操作（status / diff）走 libgit2；
//! - patch 应用（hunk 级 stage / discard）沿用 git 生态通用做法，
//!   由本模块拼出**最小可用 patch 文本**后交给系统 `git apply` 执行，
//!   避免在 libgit2 里手工重建 partial diff 的复杂度。

#![allow(dead_code)] // `open` / `init` / `debug_dump_patch` 等为后续能力预留

use std::collections::HashSet;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use git2::{Delta, Diff, DiffFormat, DiffOptions, IndexAddOption, Repository, StatusOptions};

use crate::error::{AppError, AppResult};
use crate::model::{
    ChangedFile, CommitResult, ConflictBlock, ConflictKind, ConflictMergeApply, ConflictMergeData,
    ConflictResolution, FileDiff, FilePair, FileStatus, Hunk, HunkLine, HunkLineKind, RepoStatus,
    StageArea,
};

// ---------------------------------------------------------------------------
// patch 原始文本解析
// ---------------------------------------------------------------------------

/// 从 `git diff` 原始补丁文本中解析出的单文件补丁。
struct RawFilePatch {
    /// 文件头（`diff --git`、`index`、`---`、`+++`、`new file mode` 等），
    /// 用于重建 patch 时原样带回去。
    header: String,
    /// 每个 hunk 的原始文本（含 `@@` 行）。
    hunks: Vec<RawHunk>,
}

struct RawHunk {
    header: String,
    body: String,
}

impl RawFilePatch {
    /// 由文件头 + 指定 hunk 组成一个可被 `git apply` 接受的最小 patch。
    fn build(&self, hunk_index: usize) -> AppResult<String> {
        let hunk = self.hunks.get(hunk_index).ok_or(AppError::HunkOutOfRange {
            index: hunk_index,
            total: self.hunks.len(),
        })?;

        let mut out = String::new();
        out.push_str(&self.header);
        out.push_str(&hunk.header);
        out.push_str(&hunk.body);
        Ok(out)
    }

    /// 是否包含 rename 元信息（rename 场景暂不做 hunk 级操作）。
    fn is_rename(&self) -> bool {
        self.header.contains("rename from ") || self.header.contains("rename to ")
    }
}

/// 解析完整补丁文本，按 `diff --git` 切分文件。
fn parse_patch(text: &str) -> Vec<RawFilePatch> {
    let mut files: Vec<RawFilePatch> = Vec::new();
    let mut cur: Option<RawFilePatch> = None;
    let mut cur_hunk: Option<RawHunk> = None;

    for line in text.split_inclusive('\n') {
        let is_file_start = line.starts_with("diff --git ");
        let is_hunk_start = line.starts_with("@@");

        if is_file_start {
            if let Some(h) = cur_hunk.take() {
                if let Some(f) = cur.as_mut() {
                    f.hunks.push(h);
                }
            }
            if let Some(f) = cur.take() {
                files.push(f);
            }
            cur = Some(RawFilePatch {
                header: line.to_string(),
                hunks: Vec::new(),
            });
            continue;
        }

        let Some(file) = cur.as_mut() else {
            continue;
        };

        if is_hunk_start {
            if let Some(h) = cur_hunk.take() {
                file.hunks.push(h);
            }
            cur_hunk = Some(RawHunk {
                header: line.to_string(),
                body: String::new(),
            });
            continue;
        }

        match cur_hunk.as_mut() {
            Some(h) => h.body.push_str(line),
            None => file.header.push_str(line),
        }
    }

    if let Some(h) = cur_hunk.take() {
        if let Some(f) = cur.as_mut() {
            f.hunks.push(h);
        }
    }
    if let Some(f) = cur.take() {
        files.push(f);
    }

    files
}

/// 解析 `@@ -a,b +c,d @@ heading`，返回 (old_start, old_lines, new_start, new_lines, heading)。
fn parse_hunk_header(header: &str) -> (u32, u32, u32, u32, String) {
    let trimmed = header.trim_end_matches(['\n', '\r']);
    let Some(rest) = trimmed.strip_prefix("@@ ") else {
        return (0, 0, 0, 0, String::new());
    };

    let mut old_start = 0u32;
    let mut old_lines = 1u32;
    let mut new_start = 0u32;
    let mut new_lines = 1u32;

    for (i, token) in rest.split(' ').enumerate() {
        if i == 0 {
            let t = token.trim_start_matches('-');
            let mut parts = t.split(',');
            old_start = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            old_lines = parts.next().and_then(|v| v.parse().ok()).unwrap_or(1);
        } else if i == 1 {
            let t = token.trim_start_matches('+');
            let mut parts = t.split(',');
            new_start = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            new_lines = parts.next().and_then(|v| v.parse().ok()).unwrap_or(1);
        } else {
            break;
        }
    }

    // heading 是 `@@` 之后的部分
    let heading = trimmed
        .rfind("@@")
        .map(|pos| trimmed[pos + 2..].trim().to_string())
        .unwrap_or_default();

    (old_start, old_lines, new_start, new_lines, heading)
}

/// 把 hunk 原始 body 解析为带行号的 `HunkLine` 列表。
fn parse_hunk_lines(body: &str, old_start: u32, new_start: u32) -> Vec<HunkLine> {
    let mut lines: Vec<HunkLine> = Vec::new();
    let mut old_no = old_start;
    let mut new_no = new_start;

    for raw in body.split_inclusive('\n') {
        let line = raw.strip_suffix('\n').unwrap_or(raw);
        let line = line.strip_suffix('\r').unwrap_or(line);

        if line.is_empty() {
            continue;
        }

        let prefix = line.chars().next().unwrap_or(' ');

        // `\ No newline at end of file` 标记作用于上一行
        if prefix == '\\' {
            if let Some(last) = lines.last_mut() {
                last.no_newline = true;
            }
            continue;
        }

        let content = line.get(1..).unwrap_or("").to_string();

        let (kind, old_lineno, new_lineno) = match prefix {
            '+' => {
                let n = Some(new_no);
                new_no += 1;
                (HunkLineKind::Addition, None, n)
            }
            '-' => {
                let o = Some(old_no);
                old_no += 1;
                (HunkLineKind::Deletion, o, None)
            }
            ' ' => {
                let o = Some(old_no);
                let n = Some(new_no);
                old_no += 1;
                new_no += 1;
                (HunkLineKind::Context, o, n)
            }
            // 兼容为空行被裁剪上下文前缀的情况
            _ => {
                let o = Some(old_no);
                let n = Some(new_no);
                old_no += 1;
                new_no += 1;
                (HunkLineKind::Context, o, n)
            }
        };

        lines.push(HunkLine {
            kind,
            content,
            old_lineno,
            new_lineno,
            no_newline: false,
        });
    }

    lines
}

// ---------------------------------------------------------------------------
// 仓库状态
// ---------------------------------------------------------------------------

fn head_tree(repo: &Repository) -> Option<git2::Tree<'_>> {
    repo.head().ok().and_then(|h| h.peel_to_tree().ok())
}

/// 取得**最新**的索引快照。
///
/// `Repository::index()` 返回的是内存中的索引，若同一 `Repository` 实例上
/// 刚刚执行过 add / reset，需要 `read()` 刷新，否则读到的是过期内容。
/// 所有只读路径都必须经由本函数取索引。
fn fresh_index(repo: &Repository) -> AppResult<git2::Index> {
    let mut index = repo.index()?;
    index.read(true)?;
    Ok(index)
}

/// rename / copy 检测参数。默认阈值（50%）对常见重命名足够。
fn similar_opts() -> git2::DiffFindOptions {
    let mut o = git2::DiffFindOptions::new();
    o.renames(true).copies(false).rename_threshold(50);
    o
}

/// 读取仓库状态：分支、ahead/behind、三组变更文件。
pub fn read_status(repo: &Repository) -> AppResult<RepoStatus> {
    read_status_impl(repo, true)
}

/// File identities and stages, without patch line statistics or conflict content reads.
pub fn read_status_basic(repo: &Repository) -> AppResult<RepoStatus> {
    read_status_impl(repo, false)
}

/// Per-stage wall time for `read_status_impl`; prints only when `GIT_HUNK_PROFILE` is set.
struct StageProfiler {
    enabled: bool,
    since: std::time::Instant,
}

impl StageProfiler {
    fn start() -> Self {
        Self {
            enabled: std::env::var_os("GIT_HUNK_PROFILE").is_some(),
            since: std::time::Instant::now(),
        }
    }
    fn mark(&mut self, stage: &str) {
        if !self.enabled {
            return;
        }
        let now = std::time::Instant::now();
        eprintln!("[status] {stage} elapsed_us={}", (now - self.since).as_micros());
        self.since = now;
    }
}

fn read_status_impl(repo: &Repository, detailed: bool) -> AppResult<RepoStatus> {
    let mut profiler = StageProfiler::start();
    let workdir = repo
        .workdir()
        .map(|p| crate::catalog::normalize_path(&p.to_string_lossy()))
        .ok_or(AppError::NoRepo)?;

    let (branch, detached) = match repo.head() {
        Ok(head) => {
            let detached = repo.head_detached().unwrap_or(false);
            let mut name = head.shorthand().map(|s| s.to_string());
            if detached && detailed {
                if let Some(target_oid) = head.target() {
                    let short_oid = if target_oid.to_string().len() >= 7 {
                        target_oid.to_string()[..7].to_string()
                    } else {
                        target_oid.to_string()
                    };

                    let mut matched_ref = None;
                    if let Ok(branches) = repo.branches(None) {
                        for (b, _) in branches.flatten() {
                            if b.get().target() == Some(target_oid) {
                                if let Ok(Some(bname)) = b.name() {
                                    matched_ref = Some(bname.to_string());
                                    break;
                                }
                            }
                        }
                    }

                    if matched_ref.is_none() {
                        if let Ok(tags) = repo.tag_names(None) {
                            for t in tags.iter().flatten() {
                                if let Ok(r) = repo.resolve_reference_from_short_name(t) {
                                    if r.peel_to_commit().map(|c| c.id()).ok() == Some(target_oid) {
                                        matched_ref = Some(t.to_string());
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    name = Some(matched_ref.unwrap_or(short_oid));
                }
            }
            if detached && !detailed {
                name = head.target().map(|oid| oid.to_string()[..8].to_owned());
            }
            (name, detached)
        }
        Err(_) => (None, false),
    };

    profiler.mark("head");
    let (ahead, behind) = ahead_behind(repo);
    profiler.mark("ahead_behind");

    let mut staged: Vec<ChangedFile> = Vec::new();
    let mut unstaged: Vec<ChangedFile> = Vec::new();
    let mut untracked: Vec<ChangedFile> = Vec::new();
    let mut conflicted_paths = HashSet::new();

    let tree = head_tree(repo);
    let index = fresh_index(repo)?;

    // 已暂存：HEAD -> index
    let mut staged_opts = DiffOptions::new();
    staged_opts.include_typechange(true);
    if let Ok(mut diff) =
        repo.diff_tree_to_index(tree.as_ref(), Some(&index), Some(&mut staged_opts))
    {
        // rename 检测要在 Diff 上做；开启后重命名不会被拆成「删除 + 新增」
        let mut find = similar_opts();
        let _ = diff.find_similar(Some(&mut find));
        collect_files(&diff, StageArea::Staged, &mut staged, detailed)?;
    }
    profiler.mark("staged_diff_with_rename_detection");

    // 未暂存：index -> workdir（不含未跟踪，未跟踪单独来自 statuses）
    let mut opts = DiffOptions::new();
    opts.include_untracked(false).include_typechange(true);
    if let Ok(diff) = repo.diff_index_to_workdir(Some(&index), Some(&mut opts)) {
        collect_files(&diff, StageArea::Unstaged, &mut unstaged, detailed)?;
    }
    profiler.mark("unstaged_diff");

    // 未跟踪 + 冲突
    let mut sopts = StatusOptions::new();
    sopts
        .include_untracked(true)
        .recurse_untracked_dirs(true)
        .exclude_submodules(true);

    if let Ok(statuses) = repo.statuses(Some(&mut sopts)) {
        for entry in statuses.iter() {
            let status = entry.status();
            let Some(path) = entry.path() else { continue };
            let path = path.replace('\\', "/");

            if status.is_conflicted() {
                // Keep the status API as the source of truth for conflicts. A conflicted
                // path belongs only in the unresolved-conflicts group, even if a diff
                // also reported it in another status area.
                conflicted_paths.insert(path.clone());
                unstaged.retain(|file| file.path != path);
                unstaged.push(ChangedFile {
                    conflict_count: if detailed {
                        conflict_block_count(repo, &path)
                    } else {
                        0
                    },
                    path,
                    old_path: None,
                    status: FileStatus::Conflicted,
                    area: StageArea::Unstaged,
                    additions: 0,
                    deletions: 0,
                    binary: false,
                });
                continue;
            }

            if status.contains(git2::Status::WT_NEW) || status.contains(git2::Status::INDEX_NEW) {
                let is_index_new = status.contains(git2::Status::INDEX_NEW);
                let is_wt_new = status.contains(git2::Status::WT_NEW);

                if is_index_new && !is_wt_new {
                    // 已 add 的新文件由 staged diff 覆盖，这里跳过
                    continue;
                }

                untracked.push(ChangedFile {
                    path,
                    old_path: None,
                    status: FileStatus::Untracked,
                    area: StageArea::Untracked,
                    additions: 0,
                    deletions: 0,
                    binary: false,
                    conflict_count: 0,
                });
            }
        }
    }

    profiler.mark("statuses_untracked_conflicts");
    staged.retain(|file| !conflicted_paths.contains(&file.path));
    untracked.retain(|file| !conflicted_paths.contains(&file.path));

    // 未跟踪文件补上新增行数（逐文件 diff，成本可接受）
    if detailed {
        fill_untracked_stats(repo, &mut untracked);
    }
    profiler.mark("untracked_stats");

    staged.sort_by(|a, b| a.path.cmp(&b.path));
    unstaged.sort_by(|a, b| a.path.cmp(&b.path));
    untracked.sort_by(|a, b| a.path.cmp(&b.path));

    let upstream = repo
        .head()
        .ok()
        .and_then(|head| head.shorthand().map(str::to_owned))
        .and_then(|name| repo.find_branch(&name, git2::BranchType::Local).ok())
        .and_then(|branch| branch.upstream().ok())
        .and_then(|upstream| upstream.name().ok().flatten().map(str::to_owned));
    Ok(RepoStatus {
        details_loaded: detailed,
        repository_id: crate::worktrees::repository_id(repo)?,
        needs_publish: crate::operations::needs_publish(repo),
        upstream,
        has_head: repo.head().and_then(|head| head.peel_to_commit()).is_ok(),
        operation: crate::operations::repository_operation(repo),
        workdir,
        branch,
        detached,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
    })
}

fn ahead_behind(repo: &Repository) -> (u32, u32) {
    let Ok(head) = repo.head() else {
        return (0, 0);
    };
    if !head.is_branch() {
        return (0, 0);
    }
    let Some(name) = head.shorthand() else {
        return (0, 0);
    };
    let Ok(branch) = repo.find_branch(name, git2::BranchType::Local) else {
        return (0, 0);
    };
    let Ok(upstream) = branch.upstream() else {
        return (0, 0);
    };
    let (Some(local), Some(remote)) = (branch.get().target(), upstream.get().target()) else {
        return (0, 0);
    };
    repo.graph_ahead_behind(local, remote)
        .map(|(a, b)| (a as u32, b as u32))
        .unwrap_or((0, 0))
}

fn collect_files(
    diff: &Diff<'_>,
    area: StageArea,
    out: &mut Vec<ChangedFile>,
    detailed: bool,
) -> AppResult<()> {
    let deltas = diff.deltas();
    let total = deltas.len();
    // 变更文件数量较多时跳过耗时的全文 Patch 逐行解析，秒级即刻返回
    let compute_line_stats = detailed && total <= 50;

    for (idx, delta) in deltas.enumerate() {
        let Some(file) = delta_to_changed_file(&delta, area, None) else {
            continue;
        };
        let mut entry = file;

        if compute_line_stats
            && !entry.binary
            && delta.old_file().size() <= crate::model::MAX_PREVIEW_BYTES as u64
            && delta.new_file().size() <= crate::model::MAX_PREVIEW_BYTES as u64
        {
            if let Ok(Some(patch)) = git2::Patch::from_diff(diff, idx) {
                if let Ok((_, add, del)) = patch.line_stats() {
                    entry.additions = add as u32;
                    entry.deletions = del as u32;
                }
            }
        }

        out.push(entry);
    }
    Ok(())
}

fn delta_to_changed_file(
    delta: &git2::DiffDelta<'_>,
    area: StageArea,
    _stats: Option<(u32, u32)>,
) -> Option<ChangedFile> {
    let status = match delta.status() {
        Delta::Added | Delta::Untracked => {
            if matches!(area, StageArea::Untracked) {
                FileStatus::Untracked
            } else {
                FileStatus::Added
            }
        }
        Delta::Deleted => FileStatus::Deleted,
        Delta::Modified => FileStatus::Modified,
        Delta::Renamed => FileStatus::Renamed,
        Delta::Typechange => FileStatus::TypeChange,
        Delta::Conflicted => FileStatus::Conflicted,
        Delta::Copied => FileStatus::Added,
        _ => return None,
    };

    let new_path = delta
        .new_file()
        .path()
        .map(|p| p.to_string_lossy().replace('\\', "/"));
    let old_path = delta
        .old_file()
        .path()
        .map(|p| p.to_string_lossy().replace('\\', "/"));

    let path = new_path.clone().or_else(|| old_path.clone())?;

    let binary = delta.new_file().is_binary() || delta.old_file().is_binary();

    Some(ChangedFile {
        path,
        old_path: if status == FileStatus::Renamed || status == FileStatus::Deleted {
            old_path.filter(|p| Some(p) != new_path.as_ref())
        } else {
            None
        },
        status,
        area,
        additions: 0,
        deletions: 0,
        binary,
        conflict_count: 0,
    })
}

fn conflict_block_count(repo: &Repository, path: &str) -> u32 {
    let Some(workdir) = repo.workdir() else {
        return 0;
    };
    let file = workdir.join(path);
    if file
        .metadata()
        .is_ok_and(|meta| meta.len() > crate::model::MAX_PREVIEW_BYTES as u64)
    {
        return 0;
    }
    let Ok(bytes) = std::fs::read(file) else {
        return 0;
    };
    let Ok(content) = std::str::from_utf8(&bytes) else {
        return 0;
    };
    parse_conflict_blocks(content)
        .map(|blocks| blocks.len() as u32)
        .unwrap_or(0)
}

/// 为未跟踪文件补上新增行数统计。
///
/// libgit2 不会为未跟踪文件产出带内容的 delta（只给一个空 delta），
/// 因此 `Patch::line_stats()` 拿不到行数。这里直接读取文件统计行数，
/// 与 `synthesize_untracked_diff` 的口径保持一致。
fn fill_untracked_stats(repo: &Repository, files: &mut [ChangedFile]) {
    use std::io::Read as _;

    const MAX_UNTRACKED_STAT_BYTES: u64 = 2 * 1024 * 1024;
    const SNIFF_BYTES: usize = 8000;

    let Some(workdir) = repo.workdir() else {
        return;
    };
    for entry in files.iter_mut() {
        let abs = workdir.join(&entry.path);
        let Ok(meta) = std::fs::metadata(&abs) else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_UNTRACKED_STAT_BYTES {
            entry.binary = true;
            continue;
        }
        let Ok(mut file) = std::fs::File::open(&abs) else {
            continue;
        };
        let mut sniff = [0u8; SNIFF_BYTES];
        let Ok(n) = file.read(&mut sniff) else {
            continue;
        };
        if sniff[..n].contains(&0) {
            entry.binary = true;
            continue;
        }
        let bytes = if n < SNIFF_BYTES {
            sniff[..n].to_vec()
        } else {
            let mut rest = Vec::with_capacity(meta.len() as usize);
            rest.extend_from_slice(&sniff[..n]);
            if file.read_to_end(&mut rest).is_err() {
                continue;
            }
            rest
        };
        let text = String::from_utf8_lossy(&bytes);
        let lines = count_lines(&text);
        entry.additions = lines;
        entry.deletions = 0;
    }
}

/// 统计文本行数，口径与 diff hunk 一致：末尾有换行时最后一行不额外计数。
fn count_lines(text: &str) -> u32 {
    if text.is_empty() {
        return 0;
    }
    let mut n = text.matches('\n').count() as u32;
    if !text.ends_with('\n') {
        n += 1;
    }
    n
}

// ---------------------------------------------------------------------------
// 单文件 diff
// ---------------------------------------------------------------------------

/// 取单文件 diff（含结构化 hunk 与原始 patch 文本）。
///
/// 注意两个 libgit2 行为：
/// 1. `Repository::index()` 返回内存缓存的索引快照。执行过 stage/unstage 后
///    必须用 `index.read()` 重新加载，否则会读到过期内容。
/// 2. 未跟踪文件在 `diff_index_to_workdir` 中只会产生一个**空** delta（没有
///    hunk），因此需要自行读取文件内容合成「纯新增」hunk 与对应 patch。
fn file_diff_raw(
    repo: &Repository,
    path: &str,
    area: StageArea,
) -> AppResult<(FileDiff, Option<RawFilePatch>)> {
    use std::hash::{Hash, Hasher};
    let (mut diff, raw) = file_diff_raw_unversioned(repo, path, area)?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    repo.path().hash(&mut hash);
    repo.head()
        .ok()
        .and_then(|head| head.target())
        .hash(&mut hash);
    serde_json::to_vec(&diff)
        .map_err(|e| AppError::State(e.to_string()))?
        .hash(&mut hash);
    diff.version_token = Some(format!("{:016x}", hash.finish()));
    Ok((diff, raw))
}

fn blob_is_oversized(repo: &Repository, oid: git2::Oid) -> bool {
    repo.odb()
        .and_then(|odb| odb.read_header(oid))
        .map(|(size, _)| size > crate::model::MAX_PREVIEW_BYTES)
        .unwrap_or(false)
}

fn truncated_diff(path: &str, area: StageArea, status: FileStatus) -> FileDiff {
    FileDiff {
        version_token: None,
        path: path.to_string(),
        old_path: None,
        status,
        area,
        binary: false,
        hunks: Vec::new(),
        additions: 0,
        deletions: 0,
        truncated: true,
    }
}

pub(crate) fn empty_pair(diff: FileDiff) -> FilePair {
    FilePair {
        version_token: diff.version_token,
        old_exists: !matches!(diff.status, FileStatus::Added | FileStatus::Untracked),
        new_exists: diff.status != FileStatus::Deleted,
        path: diff.path,
        old_path: diff.old_path,
        status: diff.status,
        old_content: String::new(),
        new_content: String::new(),
        binary: diff.binary,
        truncated: true,
        hunks: Vec::new(),
        additions: 0,
        deletions: 0,
        conflict_blocks: Vec::new(),
        conflict_working_content: None,
    }
}

fn file_diff_raw_unversioned(
    repo: &Repository,
    path: &str,
    area: StageArea,
) -> AppResult<(FileDiff, Option<RawFilePatch>)> {
    let index = fresh_index(repo)?;
    let normalized = path.replace('\\', "/");

    let relative = Path::new(&normalized);
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        return Err(AppError::InvalidPath(normalized));
    }
    let disk_big = !matches!(area, StageArea::Staged)
        && repo
            .workdir()
            .and_then(|root| root.join(relative).metadata().ok())
            .is_some_and(|meta| meta.len() > crate::model::MAX_PREVIEW_BYTES as u64);
    let index_big = index
        .get_path(relative, 0)
        .is_some_and(|entry| blob_is_oversized(repo, entry.id));
    let head_big = matches!(area, StageArea::Staged)
        && head_tree(repo)
            .and_then(|tree| tree.get_path(relative).ok())
            .is_some_and(|entry| blob_is_oversized(repo, entry.id()));
    if disk_big || index_big || head_big {
        let status = repo
            .status_file(relative)
            .unwrap_or(git2::Status::WT_MODIFIED);
        let kind = if matches!(area, StageArea::Untracked) {
            FileStatus::Untracked
        } else if status.intersects(git2::Status::WT_DELETED | git2::Status::INDEX_DELETED) {
            FileStatus::Deleted
        } else if status.contains(git2::Status::INDEX_NEW) {
            FileStatus::Added
        } else {
            FileStatus::Modified
        };
        return Ok((truncated_diff(&normalized, area, kind), None));
    }

    // 未跟踪文件：直接合成新增 hunk，不走 libgit2 的 diff
    if matches!(area, StageArea::Untracked) {
        return synthesize_untracked_diff(repo, &normalized);
    }

    let mut opts = DiffOptions::new();
    opts.pathspec(&normalized).include_typechange(true);

    let mut diff = match area {
        StageArea::Staged => {
            let tree = head_tree(repo);
            repo.diff_tree_to_index(tree.as_ref(), Some(&index), Some(&mut opts))?
        }
        _ => repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?,
    };

    let raw_text = collect_patch_text(&mut diff);
    let mut patches = parse_patch(&raw_text);
    let raw = if patches.is_empty() {
        None
    } else {
        Some(patches.remove(0))
    };

    let mut diff_meta: Option<FileDiff> = None;
    for delta in diff.deltas() {
        let Some(file) = delta_to_changed_file(&delta, area, None) else {
            continue;
        };
        diff_meta = Some(FileDiff {
            version_token: None,
            path: file.path,
            old_path: file.old_path,
            status: file.status,
            area,
            binary: file.binary,
            hunks: Vec::new(),
            additions: 0,
            deletions: 0,
            truncated: false,
        });
        break;
    }

    let mut meta = match diff_meta {
        Some(m) => m,
        None => FileDiff {
            version_token: None,
            path: normalized,
            old_path: None,
            status: FileStatus::Modified,
            area,
            binary: false,
            hunks: Vec::new(),
            additions: 0,
            deletions: 0,
            truncated: false,
        },
    };

    if meta.binary || raw_text.is_empty() {
        return Ok((meta, raw));
    }

    if let Some(raw_patch) = raw.as_ref() {
        let total_hunks = raw_patch.hunks.len();
        for (i, hunk) in raw_patch.hunks.iter().enumerate() {
            if i >= total_hunks {
                break;
            }
            let (old_start, old_lines, new_start, new_lines, _heading) =
                parse_hunk_header(&hunk.header);

            let lines = parse_hunk_lines(&hunk.body, old_start, new_start);

            let additions = lines
                .iter()
                .filter(|l| l.kind == HunkLineKind::Addition)
                .count() as u32;
            let deletions = lines
                .iter()
                .filter(|l| l.kind == HunkLineKind::Deletion)
                .count() as u32;

            meta.additions += additions;
            meta.deletions += deletions;
            meta.hunks.push(Hunk {
                index: i,
                header: hunk.header.trim_end_matches(['\n', '\r']).to_string(),
                old_start,
                old_lines,
                new_start,
                new_lines,
                lines,
                additions,
                deletions,
            });
        }
    }

    Ok((meta, raw))
}

/// 读取单文件 diff 供前端展示。
pub fn read_file_diff(repo: &Repository, path: &str, area: StageArea) -> AppResult<FileDiff> {
    let (diff, _raw) = file_diff_raw(repo, path, area)?;
    Ok(diff)
}

/// 读取工作区单文件的完整前后内容（FilePair），供统一的 SideBySideDiff 组件渲染。
pub fn read_workdir_file_pair(
    repo: &Repository,
    path: &str,
    area: StageArea,
) -> AppResult<FilePair> {
    if matches!(area, StageArea::Unstaged) {
        if let Some(pair) = read_conflict_file_pair(repo, path)? {
            return Ok(pair);
        }
    }

    let (diff, _) = file_diff_raw(repo, path, area)?;
    if diff.truncated {
        return Ok(empty_pair(diff));
    }

    let old_path_str = diff.old_path.as_deref().unwrap_or(&diff.path);
    let workdir = repo
        .workdir()
        .ok_or_else(|| AppError::State("bare repository has no working directory".into()))?;

    let (old_blob, old_exists) = match area {
        StageArea::Untracked => (None, false),
        StageArea::Unstaged => {
            let index = fresh_index(repo)?;
            let entry = index.get_path(Path::new(old_path_str), 0);
            let blob = entry.and_then(|e| repo.find_blob(e.id).ok());
            let exists = blob.is_some();
            (blob, exists)
        }
        StageArea::Staged => {
            let tree = head_tree(repo);
            let blob = tree.as_ref().and_then(|t| {
                let entry = t.get_path(Path::new(old_path_str)).ok()?;
                if entry.kind() == Some(git2::ObjectType::Blob) {
                    repo.find_blob(entry.id()).ok()
                } else {
                    None
                }
            });
            let exists = blob.is_some();
            (blob, exists)
        }
    };

    let mut new_disk_bytes: Option<Vec<u8>> = None;
    let mut new_index_blob: Option<git2::Blob<'_>> = None;
    let new_exists = match area {
        StageArea::Untracked | StageArea::Unstaged => {
            if diff.status == FileStatus::Deleted {
                false
            } else {
                let abs = workdir.join(&diff.path);
                if abs.exists() {
                    new_disk_bytes = std::fs::read(&abs).ok();
                    new_disk_bytes.is_some()
                } else {
                    false
                }
            }
        }
        StageArea::Staged => {
            if diff.status == FileStatus::Deleted {
                false
            } else {
                let index = fresh_index(repo)?;
                let entry = index.get_path(Path::new(&diff.path), 0);
                new_index_blob = entry.and_then(|e| repo.find_blob(e.id).ok());
                new_index_blob.is_some()
            }
        }
    };

    let old_size = old_blob.as_ref().map(|b| b.size()).unwrap_or(0);
    let new_size = match area {
        StageArea::Untracked | StageArea::Unstaged => {
            new_disk_bytes.as_ref().map(|b| b.len()).unwrap_or(0)
        }
        StageArea::Staged => new_index_blob.as_ref().map(|b| b.size()).unwrap_or(0),
    };

    let too_big =
        old_size > crate::model::MAX_PREVIEW_BYTES || new_size > crate::model::MAX_PREVIEW_BYTES;

    let binary = diff.binary
        || old_blob.as_ref().map(|b| b.is_binary()).unwrap_or(false)
        || match area {
            StageArea::Untracked | StageArea::Unstaged => new_disk_bytes
                .as_ref()
                .map(|b| b.iter().take(8000).any(|&x| x == 0))
                .unwrap_or(false),
            StageArea::Staged => new_index_blob
                .as_ref()
                .map(|b| b.is_binary())
                .unwrap_or(false),
        };

    let (old_content, new_content) = if binary || too_big {
        (String::new(), String::new())
    } else {
        let oc = old_blob
            .as_ref()
            .map(|b| String::from_utf8_lossy(b.content()).to_string())
            .unwrap_or_default();
        let nc = match area {
            StageArea::Untracked | StageArea::Unstaged => new_disk_bytes
                .as_ref()
                .map(|b| String::from_utf8_lossy(&b).to_string())
                .unwrap_or_default(),
            StageArea::Staged => new_index_blob
                .as_ref()
                .map(|b| String::from_utf8_lossy(b.content()).to_string())
                .unwrap_or_default(),
        };
        (oc, nc)
    };

    Ok(FilePair {
        version_token: diff.version_token,
        path: diff.path,
        old_path: diff.old_path,
        status: diff.status,
        old_content,
        new_content,
        old_exists,
        new_exists,
        binary,
        truncated: too_big,
        hunks: diff.hunks,
        additions: diff.additions,
        deletions: diff.deletions,
        conflict_blocks: Vec::new(),
        conflict_working_content: None,
    })
}

/// For unresolved conflicts, compare the index's ours and theirs versions directly.
/// There is no stage-0 index entry yet, so the ordinary index-to-worktree diff is empty.
fn read_conflict_file_pair(repo: &Repository, path: &str) -> AppResult<Option<FilePair>> {
    let normalized = path.replace('\\', "/");
    let index = fresh_index(repo)?;
    if [1, 2, 3].iter().any(|stage| {
        index
            .get_path(Path::new(&normalized), *stage)
            .is_some_and(|entry| blob_is_oversized(repo, entry.id))
    }) || repo
        .workdir()
        .and_then(|root| root.join(&normalized).metadata().ok())
        .is_some_and(|meta| meta.len() > crate::model::MAX_PREVIEW_BYTES as u64)
    {
        return Ok(Some(empty_pair(truncated_diff(
            &normalized,
            StageArea::Unstaged,
            FileStatus::Conflicted,
        ))));
    }
    let ours = index
        .get_path(Path::new(&normalized), 2)
        .and_then(|entry| repo.find_blob(entry.id).ok());
    let theirs = index
        .get_path(Path::new(&normalized), 3)
        .and_then(|entry| repo.find_blob(entry.id).ok());
    if ours.is_none() && theirs.is_none() {
        return Ok(None);
    }
    let binary = ours.as_ref().is_some_and(|blob| blob.is_binary())
        || theirs.as_ref().is_some_and(|blob| blob.is_binary());
    let too_big = ours
        .as_ref()
        .is_some_and(|blob| blob.size() > crate::model::MAX_PREVIEW_BYTES)
        || theirs
            .as_ref()
            .is_some_and(|blob| blob.size() > crate::model::MAX_PREVIEW_BYTES);

    let worktree = repo.workdir().ok_or(AppError::NoRepo)?;
    let abs_path = worktree.join(&normalized);
    let disk_bytes = std::fs::read(&abs_path).ok();
    let conflict_blocks = if binary || too_big {
        Vec::new()
    } else {
        disk_bytes
            .as_deref()
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .and_then(|content| parse_conflict_blocks(content).ok())
            .unwrap_or_default()
            .into_iter()
            .map(|parsed| parsed.block)
            .collect()
    };
    let conflict_working_content = if binary || too_big {
        None
    } else {
        disk_bytes
            .as_deref()
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .map(str::to_owned)
    };

    let (old_content, new_content, hunks, additions, deletions) = if binary || too_big {
        (String::new(), String::new(), Vec::new(), 0, 0)
    } else {
        let mut patch = format!("diff --git a/{normalized} b/{normalized}\n").into_bytes();
        let mut last_hunk_header: Option<Vec<u8>> = None;
        let mut opts = DiffOptions::new();
        repo.diff_blobs(
            ours.as_ref(),
            Some(&normalized),
            theirs.as_ref(),
            Some(&normalized),
            Some(&mut opts),
            None,
            None,
            None,
            Some(&mut |_delta, hunk, line| {
                let origin = line.origin();
                if let Some(hunk) = hunk {
                    let header = hunk.header();
                    if last_hunk_header.as_deref() != Some(header) {
                        patch.extend_from_slice(header);
                        last_hunk_header = Some(header.to_vec());
                    }
                }
                if matches!(origin, ' ' | '+' | '-' | '\\' | '=' | '>' | '<') {
                    patch.push(origin as u8);
                    patch.extend_from_slice(line.content());
                }
                true
            }),
        )?;

        let patch_text = String::from_utf8_lossy(&patch);
        let raw = parse_patch(&patch_text).into_iter().next();
        let hunks = raw
            .map(|raw| {
                raw.hunks
                    .iter()
                    .enumerate()
                    .map(|(index, raw_hunk)| {
                        let (old_start, old_lines, new_start, new_lines, _) =
                            parse_hunk_header(&raw_hunk.header);
                        let lines = parse_hunk_lines(&raw_hunk.body, old_start, new_start);
                        let additions = lines
                            .iter()
                            .filter(|line| line.kind == HunkLineKind::Addition)
                            .count() as u32;
                        let deletions = lines
                            .iter()
                            .filter(|line| line.kind == HunkLineKind::Deletion)
                            .count() as u32;
                        Hunk {
                            index,
                            header: raw_hunk.header.trim_end_matches(['\n', '\r']).to_string(),
                            old_start,
                            old_lines,
                            new_start,
                            new_lines,
                            lines,
                            additions,
                            deletions,
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let additions = hunks.iter().map(|hunk| hunk.additions).sum();
        let deletions = hunks.iter().map(|hunk| hunk.deletions).sum();
        (
            ours.as_ref()
                .map(|blob| String::from_utf8_lossy(blob.content()).into_owned())
                .unwrap_or_default(),
            theirs
                .as_ref()
                .map(|blob| String::from_utf8_lossy(blob.content()).into_owned())
                .unwrap_or_default(),
            hunks,
            additions,
            deletions,
        )
    };

    Ok(Some(FilePair {
        version_token: None,
        path: normalized,
        old_path: None,
        status: FileStatus::Conflicted,
        old_content,
        new_content,
        old_exists: ours.is_some(),
        new_exists: theirs.is_some(),
        binary,
        truncated: too_big,
        hunks,
        additions,
        deletions,
        conflict_blocks,
        conflict_working_content,
    }))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ConflictSection {
    Current,
    Base,
    Incoming,
}

struct ParsedConflictBlock {
    block: ConflictBlock,
    start_byte: usize,
    end_byte: usize,
}

struct ConflictBlockBuilder {
    index: usize,
    start_line: u32,
    start_byte: usize,
    current: String,
    incoming: String,
    base: Option<String>,
    section: ConflictSection,
}

fn marker_line(line: &str, marker: char) -> bool {
    let count = line.chars().take_while(|&ch| ch == marker).count();
    count >= 7 && line[count..].chars().next().is_none_or(char::is_whitespace)
}

fn parse_conflict_blocks(content: &str) -> Result<Vec<ParsedConflictBlock>, String> {
    let mut parsed = Vec::new();
    let mut current: Option<ConflictBlockBuilder> = None;
    let mut offset = 0usize;

    for (line_index, raw_line) in content.split_inclusive('\n').enumerate() {
        let line_number = line_index as u32 + 1;
        let line = raw_line.trim_end_matches(['\n', '\r']);
        let is_start = marker_line(line, '<');
        let is_base = marker_line(line, '|');
        let is_separator = marker_line(line, '=');
        let is_end = marker_line(line, '>');

        if current.is_none() {
            if is_start {
                current = Some(ConflictBlockBuilder {
                    index: parsed.len(),
                    start_line: line_number,
                    start_byte: offset,
                    current: String::new(),
                    incoming: String::new(),
                    base: None,
                    section: ConflictSection::Current,
                });
            } else if is_base || is_end {
                return Err(format!("冲突标记没有起始标记（第 {line_number} 行）"));
            }
        } else if is_start {
            return Err(format!("发现嵌套或未闭合的冲突标记（第 {line_number} 行）"));
        } else if is_base {
            let block = current.as_mut().unwrap();
            if block.section != ConflictSection::Current || block.base.is_some() {
                return Err(format!("冲突 base 标记位置无效（第 {line_number} 行）"));
            }
            block.base = Some(String::new());
            block.section = ConflictSection::Base;
        } else if is_separator {
            let block = current.as_mut().unwrap();
            if block.section == ConflictSection::Incoming {
                return Err(format!("冲突分隔标记重复（第 {line_number} 行）"));
            }
            block.section = ConflictSection::Incoming;
        } else if is_end {
            let block = current
                .take()
                .ok_or_else(|| format!("冲突结束标记没有起始标记（第 {line_number} 行）"))?;
            if block.section != ConflictSection::Incoming {
                return Err(format!("冲突缺少分隔标记（第 {line_number} 行）"));
            }
            parsed.push(ParsedConflictBlock {
                block: ConflictBlock {
                    index: block.index,
                    start_line: block.start_line,
                    end_line: line_number,
                    current_content: block.current,
                    incoming_content: block.incoming,
                    base_content: block.base,
                },
                start_byte: block.start_byte,
                end_byte: offset + raw_line.len(),
            });
        } else if let Some(block) = current.as_mut() {
            match block.section {
                ConflictSection::Current => block.current.push_str(raw_line),
                ConflictSection::Base => block.base.as_mut().unwrap().push_str(raw_line),
                ConflictSection::Incoming => block.incoming.push_str(raw_line),
            }
        }

        offset += raw_line.len();
    }

    if let Some(block) = current {
        return Err(format!("冲突标记未闭合（第 {} 行）", block.start_line));
    }
    Ok(parsed)
}

pub fn read_conflict_merge_data(repo: &Repository, path: &str) -> AppResult<ConflictMergeData> {
    use std::hash::{Hash, Hasher};

    let normalized = path.replace('\\', "/");
    let relative = Path::new(&normalized);
    if relative.as_os_str().is_empty()
        || relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err(AppError::State("invalid repository path".into()));
    }
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let abs_path = workdir.join(relative);
    let index = fresh_index(repo)?;
    let base_entry = index.get_path(relative, 1);
    let ours_entry = index.get_path(relative, 2);
    let theirs_entry = index.get_path(relative, 3);
    let Some(conflict_kind) = ConflictKind::from_stages(
        base_entry.is_some(),
        ours_entry.is_some(),
        theirs_entry.is_some(),
    ) else {
        return Err(AppError::State(
            "file has no unresolved merge stages".into(),
        ));
    };

    if [&base_entry, &ours_entry, &theirs_entry]
        .iter()
        .any(|entry| {
            entry
                .as_ref()
                .is_some_and(|entry| blob_is_oversized(repo, entry.id))
        })
        || abs_path
            .metadata()
            .is_ok_and(|meta| meta.len() > crate::model::MAX_PREVIEW_BYTES as u64)
    {
        return Err(AppError::State(
            "冲突文件超过预览上限，请使用外部编辑器解决后暂存".into(),
        ));
    }
    let base_blob = base_entry
        .as_ref()
        .and_then(|entry| repo.find_blob(entry.id).ok());
    let ours_blob = ours_entry
        .as_ref()
        .and_then(|entry| repo.find_blob(entry.id).ok());
    let theirs_blob = theirs_entry
        .as_ref()
        .and_then(|entry| repo.find_blob(entry.id).ok());
    let disk = match std::fs::read(&abs_path) {
        Ok(bytes) => Some(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let binary = base_blob.as_ref().is_some_and(|blob| blob.is_binary())
        || ours_blob.as_ref().is_some_and(|blob| blob.is_binary())
        || theirs_blob.as_ref().is_some_and(|blob| blob.is_binary())
        || disk
            .as_deref()
            .is_some_and(|bytes| bytes.iter().take(8000).any(|byte| *byte == 0));
    let too_big = base_blob
        .as_ref()
        .is_some_and(|blob| blob.size() > crate::model::MAX_PREVIEW_BYTES)
        || ours_blob
            .as_ref()
            .is_some_and(|blob| blob.size() > crate::model::MAX_PREVIEW_BYTES)
        || theirs_blob
            .as_ref()
            .is_some_and(|blob| blob.size() > crate::model::MAX_PREVIEW_BYTES);

    let base_content = if binary || too_big {
        None
    } else {
        base_blob
            .as_ref()
            .map(|blob| String::from_utf8_lossy(blob.content()).into_owned())
    };
    let ours_content = if binary || too_big {
        None
    } else {
        ours_blob
            .as_ref()
            .map(|blob| String::from_utf8_lossy(blob.content()).into_owned())
    };
    let theirs_content = if binary || too_big {
        None
    } else {
        theirs_blob
            .as_ref()
            .map(|blob| String::from_utf8_lossy(blob.content()).into_owned())
    };

    let initial_result = if binary || too_big {
        None
    } else if let (Some(base), Some(ours), Some(theirs)) = (
        base_entry.as_ref(),
        ours_entry.as_ref(),
        theirs_entry.as_ref(),
    ) {
        let merged = repo.merge_file_from_index(base, ours, theirs, None)?;
        String::from_utf8(merged.content().to_vec()).ok()
    } else {
        disk.as_deref()
            .and_then(|bytes| String::from_utf8(bytes.to_vec()).ok())
    };
    let initial_result = if binary || too_big {
        initial_result
    } else {
        disk.as_ref()
            .and_then(|bytes| String::from_utf8(bytes.clone()).ok())
            .or(initial_result)
    };
    let conflict_blocks = initial_result
        .as_deref()
        .and_then(|content| parse_conflict_blocks(content).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|parsed| parsed.block)
        .collect();

    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    repo.path().hash(&mut hasher);
    normalized.hash(&mut hasher);
    base_entry.map(|entry| entry.id).hash(&mut hasher);
    ours_entry.as_ref().map(|entry| entry.id).hash(&mut hasher);
    theirs_entry
        .as_ref()
        .map(|entry| entry.id)
        .hash(&mut hasher);
    let version_token = format!("{:016x}", hasher.finish());

    let mut worktree_hasher = std::collections::hash_map::DefaultHasher::new();
    repo.path().hash(&mut worktree_hasher);
    normalized.hash(&mut worktree_hasher);
    disk.hash(&mut worktree_hasher);

    Ok(ConflictMergeData {
        path: normalized,
        conflict_kind,
        base_content,
        ours_content,
        theirs_content,
        ours_exists: ours_entry.is_some(),
        theirs_exists: theirs_entry.is_some(),
        ours_bytes_base64: ours_blob.as_ref().map(|blob| {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD.encode(blob.content())
        }),
        theirs_bytes_base64: theirs_blob.as_ref().map(|blob| {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD.encode(blob.content())
        }),
        initial_result,
        conflict_blocks,
        worktree_exists: disk.is_some(),
        version_token,
        worktree_token: format!("{:016x}", worktree_hasher.finish()),
        binary,
    })
}

pub fn apply_conflict_merge_result(repo: &Repository, input: ConflictMergeApply) -> AppResult<()> {
    use std::hash::{Hash, Hasher};

    let relative = Path::new(&input.path);
    if relative.as_os_str().is_empty()
        || relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err(AppError::State("invalid repository path".into()));
    }
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let index = fresh_index(repo)?;
    let base = index.get_path(relative, 1);
    let ours = index.get_path(relative, 2);
    let theirs = index.get_path(relative, 3);
    if base.is_none() && ours.is_none() && theirs.is_none() {
        return Err(AppError::State(
            "file has no unresolved merge stages".into(),
        ));
    }
    let abs_path = workdir.join(relative);
    let disk = match std::fs::read(&abs_path) {
        Ok(bytes) => Some(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    repo.path().hash(&mut hasher);
    input.path.hash(&mut hasher);
    base.map(|entry| entry.id).hash(&mut hasher);
    ours.map(|entry| entry.id).hash(&mut hasher);
    theirs.map(|entry| entry.id).hash(&mut hasher);
    if format!("{:016x}", hasher.finish()) != input.version_token {
        return Err(AppError::State(
            "merge stages changed while the merge editor was open; reload before applying".into(),
        ));
    }
    let mut worktree_hasher = std::collections::hash_map::DefaultHasher::new();
    repo.path().hash(&mut worktree_hasher);
    input.path.hash(&mut worktree_hasher);
    disk.hash(&mut worktree_hasher);
    if format!("{:016x}", worktree_hasher.finish()) != input.worktree_token {
        return Err(AppError::State(
            "working file changed while the merge editor was open; reload before applying".into(),
        ));
    }

    if input.result_content.is_some() && input.result_bytes_base64.is_some() {
        return Err(AppError::State(
            "provide either text or binary merge content".into(),
        ));
    }
    if let Some(content) = input.result_content.as_deref() {
        match parse_conflict_blocks(content) {
            Ok(blocks) if !blocks.is_empty() => {
                return Err(AppError::State(
                    "merge result still contains unresolved conflict markers".into(),
                ));
            }
            Err(error) => {
                return Err(AppError::State(format!(
                    "merge result contains incomplete conflict markers: {error}"
                )));
            }
            _ => {}
        }
    }
    match (input.result_content, input.result_bytes_base64) {
        (Some(content), None) => std::fs::write(abs_path, content.as_bytes())?,
        (None, Some(content)) => {
            use base64::Engine as _;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(content)
                .map_err(|_| AppError::State("invalid binary merge content".into()))?;
            std::fs::write(abs_path, bytes)?;
        }
        (None, None) if abs_path.exists() => std::fs::remove_file(abs_path)?,
        (None, None) => {}
        (Some(_), Some(_)) => unreachable!(),
    }

    // 内容已经落盘，暂存是「完成这次解决」的最后一步。失败不回滚写入
    // （用户确认的结果不该丢），但必须把原因说清楚，不能假装成功。
    if input.stage {
        stage_file(repo, &input.path).map_err(|error| {
            AppError::State(format!(
                "冲突内容已保存，但暂存失败：{error}。请在「源代码管理」中手动暂存该文件"
            ))
        })?;
    }
    Ok(())
}

/// Resolve a conflict block in the worktree. The index remains unmerged until the
/// user explicitly stages the file.
pub fn resolve_conflict(
    repo: &Repository,
    path: &str,
    block_index: Option<usize>,
    expected_start_line: Option<u32>,
    resolution: ConflictResolution,
) -> AppResult<()> {
    if block_index.is_some() != expected_start_line.is_some() {
        return Err(AppError::State("invalid conflict block reference".into()));
    }
    let normalized = path.replace('\\', "/");
    let relative = Path::new(&normalized);
    if relative.as_os_str().is_empty()
        || relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err(AppError::State("invalid repository path".into()));
    }
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let abs_path = workdir.join(relative);
    let index = fresh_index(repo)?;
    let ours = index
        .get_path(relative, 2)
        .and_then(|entry| repo.find_blob(entry.id).ok());
    let theirs = index
        .get_path(relative, 3)
        .and_then(|entry| repo.find_blob(entry.id).ok());
    if ours.is_none() && theirs.is_none() {
        return Err(AppError::State(
            "file has no unresolved merge stages".into(),
        ));
    }

    if let (Some(block_index), Some(expected_line)) = (block_index, expected_start_line) {
        let bytes = std::fs::read(&abs_path)?;
        let content = std::str::from_utf8(&bytes)
            .map_err(|_| AppError::State("conflict file is not UTF-8 text".into()))?;
        let blocks = parse_conflict_blocks(content).map_err(AppError::State)?;
        let parsed = blocks
            .get(block_index)
            .filter(|block| block.block.start_line == expected_line)
            .ok_or_else(|| AppError::State("conflict block changed; refresh and retry".into()))?;
        let replacement = match resolution {
            ConflictResolution::Current => parsed.block.current_content.as_str().to_owned(),
            ConflictResolution::Incoming => parsed.block.incoming_content.as_str().to_owned(),
            ConflictResolution::Both => {
                let mut both = parsed.block.current_content.clone();
                both.push_str(&parsed.block.incoming_content);
                both
            }
        };
        let mut updated = String::with_capacity(content.len());
        updated.push_str(&content[..parsed.start_byte]);
        updated.push_str(&replacement);
        updated.push_str(&content[parsed.end_byte..]);
        std::fs::write(abs_path, updated.as_bytes())?;
    } else {
        if let Ok(bytes) = std::fs::read(&abs_path) {
            if let Ok(content) = std::str::from_utf8(&bytes) {
                let has_start_marker = content.lines().any(|line| marker_line(line, '<'));
                if has_start_marker {
                    parse_conflict_blocks(content).map_err(AppError::State)?;
                }
            }
        }
        let selected = match resolution {
            ConflictResolution::Current => ours,
            ConflictResolution::Incoming => theirs,
            ConflictResolution::Both => {
                return Err(AppError::State(
                    "accepting both requires a text conflict block".into(),
                ));
            }
        };
        if let Some(blob) = selected {
            std::fs::write(abs_path, blob.content())?;
        } else if abs_path.exists() {
            std::fs::remove_file(abs_path)?;
        }
    }

    Ok(())
}

/// 读取任意两棵树之间单文件的 diff（用于查看历史提交里的某个文件）。
///
/// 这是历史视图复用的入口：与工作区 diff 使用同一套 hunk 数据结构，
/// 因此前端可以共用 `DiffViewer`，无需第二套渲染逻辑。
pub fn read_tree_diff_file(
    repo: &Repository,
    old_tree: Option<&git2::Tree<'_>>,
    new_tree: &git2::Tree<'_>,
    path: &str,
) -> AppResult<FileDiff> {
    let normalized = path.replace('\\', "/");

    let old_entry = old_tree.and_then(|tree| tree.get_path(Path::new(&normalized)).ok());
    let new_entry = new_tree.get_path(Path::new(&normalized)).ok();
    if [&old_entry, &new_entry].iter().any(|entry| {
        entry
            .as_ref()
            .is_some_and(|entry| blob_is_oversized(repo, entry.id()))
    }) {
        let status = if new_entry.is_none() {
            FileStatus::Deleted
        } else if old_entry.is_none() {
            FileStatus::Added
        } else {
            FileStatus::Modified
        };
        return Ok(truncated_diff(&normalized, StageArea::Staged, status));
    }
    let mut opts = DiffOptions::new();
    opts.pathspec(&normalized).include_typechange(true);

    let mut diff = repo.diff_tree_to_tree(old_tree, Some(new_tree), Some(&mut opts))?;

    let mut find = similar_opts();
    let _ = diff.find_similar(Some(&mut find));

    let raw_text = collect_patch_text(&mut diff);

    let mut patches = parse_patch(&raw_text);
    let raw = if patches.is_empty() {
        None
    } else {
        Some(patches.remove(0))
    };

    // 元信息
    let mut meta = FileDiff {
        version_token: None,
        path: normalized.clone(),
        old_path: None,
        status: FileStatus::Modified,
        area: StageArea::Staged,
        binary: false,
        hunks: Vec::new(),
        additions: 0,
        deletions: 0,
        truncated: false,
    };

    for delta in diff.deltas() {
        if let Some(file) = delta_to_changed_file(&delta, StageArea::Staged, None) {
            meta.path = file.path;
            meta.old_path = file.old_path;
            meta.status = file.status;
            meta.binary = file.binary;
            break;
        }
    }

    if meta.binary || raw_text.is_empty() {
        return Ok(meta);
    }

    if let Some(raw_patch) = raw {
        for (i, hunk) in raw_patch.hunks.iter().enumerate() {
            let (old_start, old_lines, new_start, new_lines, _h) = parse_hunk_header(&hunk.header);
            let lines = parse_hunk_lines(&hunk.body, old_start, new_start);

            let additions = lines
                .iter()
                .filter(|l| l.kind == HunkLineKind::Addition)
                .count() as u32;
            let deletions = lines
                .iter()
                .filter(|l| l.kind == HunkLineKind::Deletion)
                .count() as u32;

            meta.additions += additions;
            meta.deletions += deletions;
            meta.hunks.push(Hunk {
                index: i,
                header: hunk.header.trim_end_matches(['\n', '\r']).to_string(),
                old_start,
                old_lines,
                new_start,
                new_lines,
                lines,
                additions,
                deletions,
            });
        }
    }

    Ok(meta)
}

// ---------------------------------------------------------------------------
// patch 文本收集 与 未跟踪文件合成
// ---------------------------------------------------------------------------

/// 把 `Diff` 渲染成标准 patch 文本。
///
/// `line.content()` 只给出正文，`origin()`（+/-/空格/H/F）是独立的前缀字符，
/// 必须自己补回，否则重建出的 patch 无法被 `git apply` 识别。
fn collect_patch_text(diff: &mut Diff<'_>) -> String {
    let mut raw: Vec<u8> = Vec::new();
    match diff.print(DiffFormat::Patch, |_delta, _hunk, line| {
        let origin = line.origin();
        // 'F' = 文件级元信息行（diff --git / index / --- / +++），'H' = hunk 头，
        // 这两类 git2 已经给出带前缀的完整行。
        if origin == 'F' || origin == 'H' {
            raw.extend_from_slice(line.content());
        } else {
            raw.push(origin as u8);
            raw.extend_from_slice(line.content());
        }
        true
    }) {
        Ok(()) => String::from_utf8_lossy(&raw).to_string(),
        Err(_) => String::new(),
    }
}

/// 为未跟踪文件合成「整个文件都是新增」的 diff。
///
/// libgit2 对未跟踪文件只给空 delta，所以这里自行构造 hunk 与 patch 头，
/// 让未跟踪文件也能获得与已跟踪文件一致的 hunk 级操作体验（例如丢弃）。
fn synthesize_untracked_diff(
    repo: &Repository,
    normalized: &str,
) -> AppResult<(FileDiff, Option<RawFilePatch>)> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let abs = workdir.join(normalized);
    let bytes = std::fs::read(&abs)?;

    // 含 NUL 字节视为二进制
    let binary = bytes.iter().take(8000).any(|&b| b == 0);
    if binary {
        let meta = FileDiff {
            version_token: None,
            path: normalized.to_string(),
            old_path: None,
            status: FileStatus::Untracked,
            area: StageArea::Untracked,
            binary: true,
            hunks: Vec::new(),
            additions: 0,
            deletions: 0,
            truncated: false,
        };
        return Ok((meta, None));
    }

    let text = String::from_utf8_lossy(&bytes).to_string();
    let has_trailing_newline = text.ends_with('\n');
    let mut contents: Vec<&str> = text.split('\n').collect();
    if has_trailing_newline {
        contents.pop(); // 末尾空串不算一行
    }

    let total = contents.len() as u32;
    let lines: Vec<HunkLine> = contents
        .iter()
        .enumerate()
        .map(|(i, c)| HunkLine {
            kind: HunkLineKind::Addition,
            content: (*c).to_string(),
            old_lineno: None,
            new_lineno: Some(i as u32 + 1),
            no_newline: !has_trailing_newline && i as u32 + 1 == total,
        })
        .collect();

    let header = format!("@@ -0,0 +1,{total} @@");
    let hunk = Hunk {
        index: 0,
        header: header.clone(),
        old_start: 0,
        old_lines: 0,
        new_start: 1,
        new_lines: total,
        lines,
        additions: total,
        deletions: 0,
    };

    // 合成可被 git apply 接受的「全新文件」patch
    let mut body = String::new();
    for c in &contents {
        body.push('+');
        body.push_str(c);
        body.push('\n');
    }
    let patch_header = format!(
        "diff --git a/{p} b/{p}\nnew file mode 100644\nindex 0000000..0000000\n--- /dev/null\n+++ b/{p}\n",
        p = normalized
    );
    let raw = RawFilePatch {
        header: patch_header,
        hunks: vec![RawHunk {
            header: format!("{header}\n"),
            body,
        }],
    };

    let meta = FileDiff {
        version_token: None,
        path: normalized.to_string(),
        old_path: None,
        status: FileStatus::Untracked,
        area: StageArea::Untracked,
        binary: false,
        additions: total,
        hunks: vec![hunk],
        deletions: 0,
        truncated: false,
    };

    Ok((meta, Some(raw)))
}

// ---------------------------------------------------------------------------
// 文件级操作
// ---------------------------------------------------------------------------

fn ensure_no_unresolved_conflict_markers(
    repo: &Repository,
    requested_paths: Option<&[String]>,
) -> AppResult<()> {
    let mut options = StatusOptions::new();
    options
        .include_untracked(false)
        .recurse_untracked_dirs(true)
        .renames_head_to_index(true)
        .renames_index_to_workdir(true);
    let statuses = repo.statuses(Some(&mut options))?;
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    for entry in statuses
        .iter()
        .filter(|entry| entry.status().is_conflicted())
    {
        let Some(path) = entry.path() else { continue };
        let normalized = path.replace('\\', "/");
        if let Some(requested) = requested_paths {
            let included = requested.iter().any(|candidate| {
                let candidate = candidate.replace('\\', "/");
                normalized == candidate
                    || normalized
                        .strip_prefix(&candidate)
                        .is_some_and(|rest| rest.starts_with('/'))
            });
            if !included {
                continue;
            }
        }
        let bytes = match std::fs::read(workdir.join(&normalized)) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let Ok(content) = std::str::from_utf8(&bytes) else {
            continue;
        };
        match parse_conflict_blocks(content) {
            Ok(blocks) if blocks.is_empty() => {}
            Ok(_) => {
                return Err(AppError::State(format!(
                    "cannot stage {normalized}: resolve its conflict markers first"
                )));
            }
            Err(error) => {
                return Err(AppError::State(format!(
                    "cannot stage {normalized}: conflict markers are incomplete ({error})"
                )));
            }
        }
    }
    Ok(())
}

pub fn stage_file(repo: &Repository, path: &str) -> AppResult<()> {
    ensure_no_unresolved_conflict_markers(repo, Some(&[path.to_string()]))?;
    let mut index = fresh_index(repo)?;
    let normalized = path.replace('\\', "/");
    let p = Path::new(&normalized);
    let abs = repo.workdir().ok_or(AppError::NoRepo)?.join(p);
    if abs.exists() {
        index.add_path(p)?;
    } else {
        index.remove_path(p)?;
    }
    index.write()?;
    Ok(())
}

pub fn unstage_file(repo: &Repository, path: &str) -> AppResult<()> {
    let normalized = path.replace('\\', "/");
    match repo.head() {
        Ok(head) => {
            let obj = head.peel(git2::ObjectType::Commit)?;
            repo.reset_default(Some(&obj), &[normalized.as_str()])?;
        }
        Err(_) => {
            // 尚无提交：直接从索引移除
            let mut index = fresh_index(repo)?;
            index.remove_path(Path::new(&normalized))?;
            index.write()?;
        }
    }
    Ok(())
}

pub fn discard_file(repo: &Repository, path: &str, area: StageArea) -> AppResult<()> {
    let normalized = path.replace('\\', "/");
    match area {
        StageArea::Untracked => {
            let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
            let abs = workdir.join(&normalized);
            if abs.exists() {
                std::fs::remove_file(&abs)?;
            }
        }
        _ => {
            // 用 checkout_head 从 HEAD 内容还原，能正确处理行尾与文件模式
            let mut checkout = git2::build::CheckoutBuilder::new();
            checkout.path(&normalized).force();
            repo.checkout_head(Some(&mut checkout))?;

            // 若存在 HEAD，同时重置索引中的对应文件，确保冲突索引（stages 1/2/3）被彻底清除
            if let Ok(head) = repo.head().and_then(|h| h.peel_to_commit()) {
                let _ = repo.reset_default(Some(head.as_object()), &[&normalized]);
            }
        }
    }
    Ok(())
}

pub fn stage_paths(repo: &Repository, paths: &[String]) -> AppResult<()> {
    ensure_no_unresolved_conflict_markers(repo, Some(paths))?;
    let mut index = fresh_index(repo)?;
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    for path in paths {
        let normalized = path.replace('\\', "/");
        let p = Path::new(&normalized);
        let abs = workdir.join(p);
        if abs.exists() {
            if abs.is_dir() {
                let _ = index.add_all([&normalized], git2::IndexAddOption::DEFAULT, None);
            } else {
                let _ = index.add_path(p);
            }
        } else {
            let _ = index.remove_path(p);
        }
    }
    index.write()?;
    Ok(())
}

pub fn unstage_paths(repo: &Repository, paths: &[String]) -> AppResult<()> {
    let normalized: Vec<String> = paths.iter().map(|p| p.replace('\\', "/")).collect();
    let path_slices: Vec<&str> = normalized.iter().map(|s| s.as_str()).collect();
    match repo.head() {
        Ok(head) => {
            let obj = head.peel(git2::ObjectType::Commit)?;
            repo.reset_default(Some(&obj), &path_slices)?;
        }
        Err(_) => {
            let mut index = fresh_index(repo)?;
            for p in &normalized {
                let _ = index.remove_path(Path::new(p));
            }
            index.write()?;
        }
    }
    Ok(())
}

pub fn discard_paths(repo: &Repository, paths: &[String]) -> AppResult<()> {
    // 从暂存区还原工作区，保留已暂存内容。
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let normalized: Vec<String> = paths.iter().map(|p| p.replace('\\', "/")).collect();
    let mut args = vec!["--literal-pathspecs", "restore", "--worktree", "--"];
    args.extend(normalized.iter().map(String::as_str));
    crate::operations::run_git_cli(workdir, &args)?;
    Ok(())
}

pub fn clean_untracked_paths(repo: &Repository, paths: &[String]) -> AppResult<()> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    for path in paths {
        let normalized = path.replace('\\', "/");
        let abs = workdir.join(&normalized);
        if abs.exists() {
            if abs.is_dir() {
                let _ = std::fs::remove_dir_all(&abs);
            } else {
                let _ = std::fs::remove_file(&abs);
            }
        }
    }
    Ok(())
}

pub fn add_to_gitignore(repo: &Repository, pattern: &str) -> AppResult<()> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let gitignore_path = workdir.join(".gitignore");
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&gitignore_path)?;
    if gitignore_path.exists() {
        if let Ok(meta) = file.metadata() {
            if meta.len() > 0 {
                let content = std::fs::read_to_string(&gitignore_path).unwrap_or_default();
                if !content.ends_with('\n') {
                    writeln!(file)?;
                }
            }
        }
    }
    writeln!(file, "{}", pattern.trim())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// hunk 级操作
// ---------------------------------------------------------------------------

fn git_apply_patch(
    repo: &Repository,
    patch_text: &str,
    cached: bool,
    reverse: bool,
) -> AppResult<()> {
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    use std::io::Write as _;
    let mut tmp = tempfile::Builder::new()
        .prefix("git-hunk-")
        .suffix(".patch")
        .tempfile()?;
    tmp.write_all(patch_text.as_bytes())?;
    tmp.flush()?;

    let mut args = vec!["apply", "--whitespace=nowarn", "--recount"];
    if cached {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    let tmp_arg = tmp.path().to_string_lossy();
    args.push(&tmp_arg);
    crate::operations::run_git_cli(workdir, &args).map(|_| ())
}

fn temp_patch_path() -> PathBuf {
    let mut p = std::env::temp_dir();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    p.push(format!("git-hunk-{nanos}-{}.patch", std::process::id()));
    p
}

/// 未跟踪文件只存在于合成的新增 diff 中；按版本令牌匹配后允许用同一暂存命令操作。
fn diff_for_hunk_action(
    repo: &Repository,
    path: &str,
    area: StageArea,
    expected_version: Option<&str>,
) -> AppResult<(FileDiff, Option<RawFilePatch>)> {
    let (diff, raw) = file_diff_raw(repo, path, area)?;
    if raw.is_none() && matches!(area, StageArea::Unstaged) {
        let (untracked_diff, untracked_raw) = file_diff_raw(repo, path, StageArea::Untracked)?;
        let version_matches = match expected_version {
            Some(version) => untracked_diff.version_token.as_deref() == Some(version),
            None => true,
        };
        if untracked_raw.is_some() && version_matches {
            return Ok((untracked_diff, untracked_raw));
        }
    }
    Ok((diff, raw))
}

pub fn apply_hunk_checked(
    repo: &Repository,
    path: &str,
    hunk_index: usize,
    area: StageArea,
    expected_version: &str,
    reverse: bool,
) -> AppResult<()> {
    let (diff, raw) = diff_for_hunk_action(repo, path, area, Some(expected_version))?;
    if diff.version_token.as_deref() != Some(expected_version) {
        return Err(AppError::State(
            "文件或暂存区已变化，请刷新差异后重试".into(),
        ));
    }
    let raw = raw.ok_or_else(|| AppError::State(format!("no diff for {path}")))?;
    if raw.is_rename() {
        return Err(AppError::State("重命名文件请使用整文件操作".into()));
    }
    let patch = raw.build(hunk_index)?;
    let cached = matches!(area, StageArea::Staged) || !reverse;
    git_apply_patch(repo, &patch, cached, reverse)
}

/// 暂存单个 hunk：把 index→workdir 的补丁中第 `hunk_index` 块应用到索引。
pub fn stage_hunk(repo: &Repository, path: &str, hunk_index: usize) -> AppResult<()> {
    let (_diff, raw) = diff_for_hunk_action(repo, path, StageArea::Unstaged, None)?;
    let raw = raw.ok_or_else(|| AppError::State(format!("no diff for {path}")))?;
    if raw.is_rename() {
        return Err(AppError::State(
            "renamed files must be staged as a whole".to_string(),
        ));
    }
    let patch = raw.build(hunk_index)?;
    git_apply_patch(repo, &patch, true, false)
}

/// 取消暂存单个 hunk：把 HEAD→index 的补丁中第 `hunk_index` 块反向应用到索引。
pub fn unstage_hunk(repo: &Repository, path: &str, hunk_index: usize) -> AppResult<()> {
    let (_diff, raw) = file_diff_raw(repo, path, StageArea::Staged)?;
    let raw = raw.ok_or_else(|| AppError::State(format!("no staged diff for {path}")))?;
    if raw.is_rename() {
        return Err(AppError::State(
            "renamed files must be unstaged as a whole".to_string(),
        ));
    }
    let patch = raw.build(hunk_index)?;
    git_apply_patch(repo, &patch, true, true)
}

/// 丢弃单个 hunk：把 index→workdir 的补丁中第 `hunk_index` 块反向应用到工作区。
pub fn discard_hunk(repo: &Repository, path: &str, hunk_index: usize) -> AppResult<()> {
    let (_diff, raw) = file_diff_raw(repo, path, StageArea::Unstaged)?;
    let raw = raw.ok_or_else(|| AppError::State(format!("no diff for {path}")))?;
    if raw.is_rename() {
        return Err(AppError::State(
            "renamed files must be discarded as a whole".to_string(),
        ));
    }
    let patch = raw.build(hunk_index)?;
    git_apply_patch(repo, &patch, false, true)
}

// ---------------------------------------------------------------------------
// 提交
// ---------------------------------------------------------------------------

pub fn commit(repo: &Repository, message: &str) -> AppResult<CommitResult> {
    commit_with_options(repo, message, false)
}

pub fn commit_with_options(
    repo: &Repository,
    message: &str,
    no_verify: bool,
) -> AppResult<CommitResult> {
    if message.trim().is_empty() {
        return Err(AppError::State("commit message must not be empty".into()));
    }

    match repo.state() {
        git2::RepositoryState::Clean | git2::RepositoryState::Merge => {}
        _ => {
            return Err(AppError::State(
                "当前 Git 操作尚未完成，请使用继续或中止操作".into(),
            ));
        }
    }
    commit_via_cli(repo, message, false, no_verify)
}

pub fn amend(repo: &Repository, message: &str) -> AppResult<CommitResult> {
    amend_with_options(repo, message, false)
}

pub fn amend_with_options(
    repo: &Repository,
    message: &str,
    no_verify: bool,
) -> AppResult<CommitResult> {
    if repo.state() != git2::RepositoryState::Clean {
        return Err(AppError::State("存在进行中的 Git 操作，不能 amend".into()));
    }
    commit_via_cli(repo, message, true, no_verify)
}

fn commit_via_cli(
    repo: &Repository,
    message: &str,
    amend: bool,
    no_verify: bool,
) -> AppResult<CommitResult> {
    if message.trim().is_empty() {
        return Err(AppError::State("commit message must not be empty".into()));
    }
    let workdir = repo.workdir().ok_or(AppError::NoRepo)?;
    let mut args = vec!["commit", "-m", message];
    if amend {
        args.push("--amend");
    }
    if no_verify {
        args.push("--no-verify");
    }
    crate::operations::run_git_cli(workdir, &args)?;
    let commit = repo.head()?.peel_to_commit()?;
    let oid = commit.id();
    let short = commit
        .as_object()
        .short_id()?
        .as_str()
        .unwrap_or("")
        .to_string();
    Ok(CommitResult {
        oid: oid.to_string(),
        short_oid: short,
        summary: commit.summary().unwrap_or("").to_string(),
    })
}

/// 打开仓库；传入的可能是仓库子目录，会自动向上发现。
pub fn open(path: &str) -> AppResult<Repository> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(AppError::InvalidPath(path.to_string()));
    }
    Ok(Repository::open(p)?)
}

/// 在给定目录下发现仓库（支持子目录）。
pub fn discover(path: &str) -> AppResult<Repository> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(AppError::InvalidPath(path.to_string()));
    }
    Ok(Repository::discover(p)?)
}

/// 允许未来扩展：初始化仓库，M0 暂未暴露给前端。
#[allow(dead_code)]
pub fn init(path: &str) -> AppResult<Repository> {
    let repo = Repository::init(path)?;
    Ok(repo)
}

/// 批量暂存（保留给后续“暂存全部”使用）。
#[allow(dead_code)]
pub fn stage_all(repo: &Repository) -> AppResult<()> {
    ensure_no_unresolved_conflict_markers(repo, None)?;
    let mut index = repo.index()?;
    index.add_all(["*"].iter(), IndexAddOption::DEFAULT, None)?;
    index.write()?;
    Ok(())
}

/// 供调试：把写入临时文件的 patch 落下，便于排查。
#[allow(dead_code)]
pub fn debug_dump_patch(text: &str) -> AppResult<PathBuf> {
    let p = temp_patch_path();
    let mut f = std::fs::File::create(&p)?;
    f.write_all(text.as_bytes())?;
    Ok(p)
}

#[cfg(test)]
mod conflict_marker_tests {
    use super::parse_conflict_blocks;

    #[test]
    fn parses_multiple_and_diff3_conflict_blocks() {
        let content = concat!(
            "before\n",
            "<<<<<<< HEAD\ncurrent one\n=======\nincoming one\n>>>>>>> topic\n",
            "between\n",
            "<<<<<<< HEAD\ncurrent two\n||||||| base\nbase two\n=======\nincoming two\n>>>>>>> topic\n",
            "after\n",
        );
        let blocks = parse_conflict_blocks(content).unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].block.current_content, "current one\n");
        assert_eq!(blocks[0].block.incoming_content, "incoming one\n");
        assert_eq!(blocks[0].block.base_content, None);
        assert_eq!(blocks[1].block.current_content, "current two\n");
        assert_eq!(blocks[1].block.incoming_content, "incoming two\n");
        assert_eq!(blocks[1].block.base_content.as_deref(), Some("base two\n"));
        assert!(blocks[0].block.start_line < blocks[1].block.start_line);
    }

    #[test]
    fn rejects_incomplete_conflict_markers() {
        let content = "<<<<<<< HEAD\ncurrent\n>>>>>>> topic\n";
        assert!(parse_conflict_blocks(content).is_err());
        assert!(parse_conflict_blocks(">>>>>>> topic\n").is_err());
    }
}
