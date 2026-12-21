//! 提交信息生成的 Git 变更采集。
//!
//! 这里只读仓库：不暂存、不修改 index、不改工作区。补丁保留完整内容与行数，
//! 不设置文件大小或字符预算；上下文是否放得下由 generator 通过分批分析处理。

use std::fs::File;
use std::io::Read;
use std::path::Path;

use git2::{
    Delta, DiffFindOptions, DiffFlags, DiffOptions, ErrorCode, ObjectType, Oid, Patch, Repository,
};
use serde::Serialize;

use crate::error::{AppError, AppResult};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeUnit {
    pub id: u32,
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
    pub patch: String,
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct ChangeSnapshot {
    pub fingerprint: String,
    pub units: Vec<ChangeUnit>,
    pub base_oid: Option<String>,
    pub target_tree_oid: Option<String>,
}

/// 采集一次提交会包含的净变更。`scope` 为 "staged" 或 "all"。
pub fn collect_change_snapshot(
    repo: &Repository,
    scope: &str,
    amend: bool,
) -> AppResult<ChangeSnapshot> {
    if scope != "staged" && scope != "all" {
        return Err(AppError::State("AI 生成范围无效，只能是 staged 或 all".into()));
    }
    let head = match repo.head() {
        Ok(head) => Some(head.peel_to_commit().map_err(|e| {
            AppError::State(format!("无法读取当前 HEAD 提交：{e}"))
        })?),
        Err(error) if error.code() == ErrorCode::UnbornBranch => None,
        Err(error) => return Err(AppError::State(format!("无法读取当前 HEAD：{error}"))),
    };
    if amend && head.is_none() {
        return Err(AppError::State("尚无提交，无法生成修改上次提交的计划".into()));
    }
    let base_tree = match head.as_ref() {
        Some(commit) if amend => {
            if commit.parent_count() == 0 {
                None
            } else {
                Some(
                    commit
                        .parent(0)
                        .and_then(|parent| parent.tree())
                        .map_err(|e| AppError::State(format!("无法读取 HEAD 的父提交：{e}")))?,
                )
            }
        }
        Some(commit) => Some(
            commit
                .tree()
                .map_err(|e| AppError::State(format!("无法读取 HEAD 的树对象：{e}")))?,
        ),
        None => None,
    };

    let (mut diff, target_tree_oid) = if scope == "staged" {
        let mut index = repo
            .index()
            .map_err(|e| AppError::State(format!("无法读取暂存区：{e}")))?;
        let tree_id = index.write_tree().map_err(|e| {
            AppError::State(format!(
                "暂存区存在未解决冲突或无法写入树对象，请先处理后再生成：{e}"
            ))
        })?;
        let tree = repo
            .find_tree(tree_id)
            .map_err(|e| AppError::State(format!("无法读取暂存区树对象：{e}")))?;
        let mut opts = DiffOptions::new();
        opts.include_typechange(true);
        let diff = repo
            .diff_tree_to_tree(base_tree.as_ref(), Some(&tree), Some(&mut opts))
            .map_err(|e| AppError::State(format!("无法计算暂存区差异：{e}")))?;
        (diff, Some(tree_id.to_string()))
    } else {
        if repo.is_bare() {
            return Err(AppError::State("裸仓库没有工作区，无法生成“全部更改”计划".into()));
        }
        let mut opts = DiffOptions::new();
        opts.include_typechange(true)
            .include_untracked(true)
            .recurse_untracked_dirs(true)
            .show_untracked_content(true)
            .include_ignored(false)
            .recurse_ignored_dirs(false);
        let diff = repo
            .diff_tree_to_workdir(base_tree.as_ref(), Some(&mut opts))
            .map_err(|e| AppError::State(format!("无法计算工作区净差异：{e}")))?;
        (diff, None)
    };

    let mut find = DiffFindOptions::new();
    find.renames(true)
        .copies(false)
        .rename_threshold(50);
    let _ = diff.find_similar(Some(&mut find));

    let raw = read_raw_units(&diff)?;
    let mut units: Vec<ChangeUnit> = raw
        .into_iter()
        .map(|raw| raw.unit)
        .collect();
    units.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then_with(|| a.old_path.cmp(&b.old_path))
    });
    for (index, unit) in units.iter_mut().enumerate() {
        unit.id = index as u32;
    }

    let base_oid = base_tree.as_ref().map(|tree| tree.id().to_string());
    let fingerprint = if let Some(target_oid) = target_tree_oid.as_deref() {
        canonical_oid(&format!(
            "git-hunk-ai-change-v1\nscope=staged\namend={amend}\nbase={}\ntarget={target_oid}\n",
            base_oid.as_deref().unwrap_or("empty")
        ))?
    } else {
        let workdir = repo
            .workdir()
            .ok_or_else(|| AppError::State("仓库没有工作区".into()))?;
        let mut canonical = String::new();
        canonical.push_str("git-hunk-ai-change-v1\nscope=all\n");
        canonical.push_str(&format!("amend={amend}\nbase={}\n", base_oid.as_deref().unwrap_or("empty")));
        for unit in &units {
            canonical.push_str(&format!(
                "\nUNIT {} {} {:?} {} {} {} {}\n",
                unit.id,
                unit.path,
                unit.old_path,
                unit.status,
                unit.additions,
                unit.deletions,
                unit.binary
            ));
            if unit.binary {
                canonical.push_str(&binary_content_digest(
                    workdir,
                    &unit.path,
                    &unit.status,
                ));
                canonical.push('\n');
            } else {
                canonical.push_str(&unit.patch);
                if !unit.patch.ends_with('\n') {
                    canonical.push('\n');
                }
            }
        }
        canonical_oid(&canonical)?
    };

    Ok(ChangeSnapshot {
        fingerprint,
        units,
        base_oid,
        target_tree_oid,
    })
}

struct RawUnit {
    unit: ChangeUnit,
}

fn read_raw_units(diff: &git2::Diff<'_>) -> AppResult<Vec<RawUnit>> {
    let mut result = Vec::new();
    let count = diff.deltas().len();
    for index in 0..count {
        let delta = diff
            .get_delta(index)
            .ok_or_else(|| AppError::State("无法读取差异文件条目".into()))?;
        if matches!(delta.status(), Delta::Unmodified | Delta::Ignored) {
            continue;
        }
        let new_file = delta.new_file();
        let old_file = delta.old_file();
        let path = new_file
            .path()
            .or_else(|| old_file.path())
            .ok_or_else(|| AppError::State("差异条目缺少文件路径".into()))?
            .to_string_lossy()
            .replace('\\', "/");
        let old_path = if matches!(delta.status(), Delta::Renamed | Delta::Copied) {
            old_file
                .path()
                .map(|path| path.to_string_lossy().replace('\\', "/"))
                .filter(|old| old != &path)
        } else {
            None
        };
        let status = match delta.status() {
            Delta::Added => "added",
            Delta::Deleted => "deleted",
            Delta::Modified => "modified",
            Delta::Renamed => "renamed",
            Delta::Copied => "copied",
            Delta::Typechange => "typechange",
            Delta::Untracked => "untracked",
            Delta::Conflicted => "conflicted",
            _ => "modified",
        }
        .to_string();
        let flags_binary = delta.flags().contains(DiffFlags::BINARY);
        let patch_obj = Patch::from_diff(diff, index)
            .map_err(|e| AppError::State(format!("无法读取 {path} 的补丁：{e}")))?;
        let (mut additions, mut deletions, mut patch, mut binary) =
            (0u32, 0u32, String::new(), flags_binary);
        if let Some(mut patch_ref) = patch_obj {
            if let Ok((_, adds, dels)) = patch_ref.line_stats() {
                additions = adds.min(u32::MAX as usize) as u32;
                deletions = dels.min(u32::MAX as usize) as u32;
            }
            if !binary {
                let buffer = patch_ref
                    .to_buf()
                    .map_err(|e| AppError::State(format!("无法输出 {path} 的补丁：{e}")))?;
                patch = String::from_utf8_lossy(&buffer).into_owned();
                // libgit2 对某些二进制条目没有设置 flags，但补丁只包含一行说明。
                if patch.contains("\nBinary files ") || patch.contains("GIT binary patch") {
                    binary = true;
                }
            }
        }
        if binary {
            patch.clear();
            additions = 0;
            deletions = 0;
        }
        result.push(RawUnit {
            unit: ChangeUnit {
                id: 0,
                path,
                old_path,
                status,
                additions,
                deletions,
                binary,
                patch,
            },
        });
    }
    Ok(result)
}

fn canonical_oid(content: &str) -> AppResult<String> {
    Ok(Oid::hash_object(ObjectType::Blob, content.as_bytes())
        .map_err(|e| AppError::State(format!("无法计算变更指纹：{e}")))?
        .to_string())
}

/// 以流式 FNV-1a 读取二进制文件生成指纹，不保存或发送其内容。
fn binary_content_digest(workdir: &Path, path: &str, status: &str) -> String {
    if status == "deleted" {
        return "deleted".into();
    }
    let full = workdir.join(path);
    let mut file = match File::open(&full) {
        Ok(file) => file,
        Err(error) => return format!("unreadable:{error}"),
    };
    let mut hash: u64 = 0xcbf29ce484222325;
    let mut buffer = [0u8; 65536];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                for byte in &buffer[..read] {
                    hash ^= *byte as u64;
                    hash = hash.wrapping_mul(0x100000001b3);
                }
            }
            Err(error) => return format!("unreadable:{error}"),
        }
    }
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::{IndexAddOption, Signature, Time};
    use std::fs;

    fn init_repo() -> (tempfile::TempDir, Repository) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Tester").unwrap();
        config.set_str("user.email", "tester@example.com").unwrap();
        (dir, repo)
    }

    fn write(dir: &Path, relative: &str, content: &str) {
        let path = dir.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn commit_all(repo: &Repository, message: &str) -> Oid {
        let mut index = repo.index().unwrap();
        index
            .add_all(["*"].iter(), IndexAddOption::DEFAULT, None)
            .unwrap();
        index.write().unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let sig = Signature::new("Tester", "tester@example.com", &Time::new(1, 0)).unwrap();
        let parent = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        let parents: Vec<_> = parent.iter().collect();
        repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parents)
            .unwrap()
    }

    #[test]
    fn staged_snapshot_tracks_index_not_worktree() {
        let (dir, repo) = init_repo();
        write(dir.path(), "a.txt", "one\n");
        commit_all(&repo, "init");
        write(dir.path(), "a.txt", "one\ntwo\n");
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.write().unwrap();
        write(dir.path(), "a.txt", "worktree only\n");

        let staged = collect_change_snapshot(&repo, "staged", false).unwrap();
        assert_eq!(staged.units.len(), 1);
        assert!(staged.units[0].patch.contains("+two"));
        assert!(!staged.units[0].patch.contains("worktree only"));

        let all = collect_change_snapshot(&repo, "all", false).unwrap();
        assert_eq!(all.units.len(), 1);
        assert!(all.units[0].patch.contains("+worktree only"));
        assert_ne!(staged.fingerprint, all.fingerprint);
    }

    #[test]
    fn all_snapshot_includes_untracked_but_not_ignored() {
        let (dir, repo) = init_repo();
        write(dir.path(), "a.txt", "one\n");
        write(dir.path(), ".gitignore", "ignored.txt\n");
        commit_all(&repo, "init");
        write(dir.path(), "new.txt", "hello\n");
        write(dir.path(), "ignored.txt", "secret\n");
        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        let paths: Vec<_> = snapshot.units.iter().map(|u| u.path.as_str()).collect();
        assert!(paths.contains(&"new.txt"));
        assert!(!paths.contains(&"ignored.txt"));
        let unit = snapshot.units.iter().find(|u| u.path == "new.txt").unwrap();
        assert!(unit.patch.contains("+hello"));
        assert_eq!(unit.additions, 1);
    }

    #[test]
    fn root_and_amend_use_empty_base_when_needed() {
        let (dir, repo) = init_repo();
        write(dir.path(), "a.txt", "one\n");
        let first = commit_all(&repo, "root");
        let first_tree = repo.find_commit(first).unwrap().tree().unwrap().id().to_string();
        let staged = collect_change_snapshot(&repo, "staged", false).unwrap();
        assert!(staged.base_oid.is_some());
        let amend_root = collect_change_snapshot(&repo, "staged", true).unwrap();
        assert!(amend_root.base_oid.is_none());
        assert_eq!(amend_root.units.len(), 1);

        write(dir.path(), "a.txt", "two\n");
        commit_all(&repo, "second");
        let amend = collect_change_snapshot(&repo, "staged", true).unwrap();
        assert_eq!(amend.units.len(), 1);
        assert!(amend.units[0].patch.contains("-one"));
        assert_eq!(amend.base_oid.as_deref(), Some(first_tree.as_str()));
    }

    #[test]
    fn renamed_files_are_grouped_and_binary_content_is_metadata_only() {
        let (dir, repo) = init_repo();
        write(dir.path(), "old.txt", "alpha\nbeta\ngamma\n");
        commit_all(&repo, "init");
        fs::rename(dir.path().join("old.txt"), dir.path().join("new.txt")).unwrap();
        let mut index = repo.index().unwrap();
        index.remove_path(Path::new("old.txt")).unwrap();
        index.add_path(Path::new("new.txt")).unwrap();
        index.write().unwrap();
        write(dir.path(), "blob.bin", "hello\0world");
        let snapshot = collect_change_snapshot(&repo, "staged", false).unwrap();
        let rename = snapshot.units.iter().find(|u| u.path == "new.txt").unwrap();
        assert_eq!(rename.old_path.as_deref(), Some("old.txt"));
        assert_eq!(rename.status, "renamed");
        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        let binary = snapshot.units.iter().find(|u| u.path == "blob.bin").unwrap();
        assert!(binary.binary);
        assert!(binary.patch.is_empty());
    }
}
