use std::collections::HashMap;

use git2::{Commit, Repository};

use super::{build_ref_map, commit_matches_query, paging};
use crate::error::{AppError, AppResult};
use crate::model::AuthorStats;

/// 与历史列表使用相同的分支、关键词和提交时间，但不受分页限制。
pub(crate) fn commit_statistics(
    repo: &Repository,
    branch: &str,
    query: &str,
    since: Option<i64>,
    until: Option<i64>,
    cancelled: impl Fn() -> bool,
) -> AppResult<Vec<AuthorStats>> {
    if matches!((since, until), (Some(start), Some(end)) if start >= end) {
        return Err(AppError::State("无效的统计时间范围".into()));
    }
    let query = query.trim().to_lowercase();
    let refs = if query.is_empty() {
        HashMap::new()
    } else {
        build_ref_map(repo)?
    };
    let mut authors = HashMap::new();
    for oid in paging::walk(repo, branch.trim())? {
        if cancelled() {
            return Err(AppError::State("已取消提交统计".into()));
        }
        let commit = repo.find_commit(oid?)?;
        let time = commit.time().seconds();
        // 拓扑顺序不保证时间单调，不能在遇到较早的提交时停止。
        if since.is_some_and(|start| time < start) || until.is_some_and(|end| time >= end) {
            continue;
        }
        if !query.is_empty() {
            let id = commit.id().to_string();
            let decorations = refs.get(&id).map(Vec::as_slice).unwrap_or_default();
            if !commit_matches_query(&commit, &id, decorations, &query) {
                continue;
            }
        }

        let author = commit.author();
        let name = author.name().unwrap_or("(unknown)");
        let email = author.email().unwrap_or("").trim().to_lowercase();
        let key = if email.is_empty() {
            format!("name:{name}")
        } else {
            format!("email:{email}")
        };
        let row = authors.entry(key).or_insert_with(|| AuthorStats {
            name: name.to_owned(),
            email,
            ..Default::default()
        });
        row.commits += 1;
        // 合并提交计次数，父分支上的改动已分别统计。
        if commit.parent_count() <= 1 {
            let (added, deleted) = line_counts(repo, &commit)?;
            row.additions += added;
            row.deletions += deleted;
        }
    }
    let mut rows: Vec<_> = authors.into_values().collect();
    rows.sort_by(|a, b| {
        b.commits
            .cmp(&a.commits)
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.email.cmp(&b.email))
    });
    Ok(rows)
}

fn line_counts(repo: &Repository, commit: &Commit<'_>) -> AppResult<(usize, usize)> {
    let parent = match commit.parent_count() {
        0 => None,
        _ => Some(commit.parent(0)?.tree()?),
    };
    let tree = commit.tree()?;
    let mut diff = repo.diff_tree_to_tree(parent.as_ref(), Some(&tree), None)?;
    if parent.is_some() {
        let mut find = git2::DiffFindOptions::new();
        diff.find_similar(Some(find.renames(true).rename_threshold(50)))?;
    }
    let stats = diff.stats()?;
    Ok((stats.insertions(), stats.deletions()))
}
