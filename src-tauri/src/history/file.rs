use crate::error::{AppError, AppResult};
use crate::model::HistoryCommit;
use git2::{BlameOptions, Delta, DiffFindOptions, DiffOptions, Oid, Repository};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct FileHistoryEntry {
    pub commit: HistoryCommit,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileHistoryPage {
    pub entries: Vec<FileHistoryEntry>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileBlameHunk {
    pub start_line: usize,
    pub line_count: usize,
    pub oid: String,
    pub author: String,
    pub email: String,
    pub timestamp: i64,
    pub summary: String,
}

fn validate_path(path: &str) -> AppResult<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
    {
        return Err(AppError::InvalidPath(path.to_owned()));
    }
    Ok(())
}

pub fn read_file_history(
    repo: &Repository,
    path: &str,
    skip: usize,
    limit: usize,
) -> AppResult<FileHistoryPage> {
    validate_path(path)?;
    let mut walk = repo.revwalk()?;
    walk.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME)?;
    walk.push_head()?;
    let wanted = skip.saturating_add(limit).saturating_add(1);
    let mut tracked_path = path.to_owned();
    let mut matches = Vec::new();
    let refs = super::build_ref_map(repo)?;
    let head = repo
        .head()
        .ok()
        .and_then(|h| h.target())
        .map(|id| id.to_string());
    for oid in walk {
        let commit = repo.find_commit(oid?)?;
        let new_tree = commit.tree()?;
        let old_tree = if commit.parent_count() > 0 {
            Some(commit.parent(0)?.tree()?)
        } else {
            None
        };
        let mut options = DiffOptions::new();
        options.include_typechange(true);
        let mut diff =
            repo.diff_tree_to_tree(old_tree.as_ref(), Some(&new_tree), Some(&mut options))?;
        let mut find = DiffFindOptions::new();
        find.renames(true).rename_threshold(50);
        let _ = diff.find_similar(Some(&mut find));
        let mut changed = false;
        let mut renamed_from = None;
        for delta in diff.deltas() {
            let old = delta
                .old_file()
                .path()
                .map(|p| p.to_string_lossy().replace('\\', "/"));
            let new = delta
                .new_file()
                .path()
                .map(|p| p.to_string_lossy().replace('\\', "/"));
            if new.as_deref() == Some(tracked_path.as_str())
                || old.as_deref() == Some(tracked_path.as_str())
            {
                changed = true;
                if delta.status() == Delta::Renamed && new.as_deref() == Some(tracked_path.as_str())
                {
                    renamed_from = old;
                }
            }
        }
        if changed {
            let oid_text = commit.id().to_string();
            let parents = commit.parent_ids().map(|id| id.to_string()).collect();
            matches.push(FileHistoryEntry {
                commit: super::build_history_commit(
                    &commit,
                    oid_text,
                    parents,
                    &refs,
                    head.as_deref(),
                ),
                path: tracked_path.clone(),
            });
            if matches.len() >= wanted {
                break;
            }
        }
        if let Some(old_path) = renamed_from {
            tracked_path = old_path;
        }
    }
    let has_more = matches.len() > skip.saturating_add(limit);
    let entries = matches.into_iter().skip(skip).take(limit).collect();
    Ok(FileHistoryPage { entries, has_more })
}

pub fn read_file_blame(
    repo: &Repository,
    oid: Option<&str>,
    buffer: Option<&str>,
    path: &str,
) -> AppResult<Vec<FileBlameHunk>> {
    validate_path(path)?;
    if let Some(oid) = oid {
        git2::Oid::from_str(oid)
            .map_err(|_| AppError::State(format!("invalid commit oid: {oid}")))?;
    }
    // 空缓冲区没有可归因的行，同时避开 libgit2 对空 buffer 的硬断言。
    if buffer.is_some_and(|text| text.is_empty()) {
        return Ok(Vec::new());
    }
    let newest = match oid {
        Some(oid) => git2::Oid::from_str(oid)
            .map_err(|_| AppError::State("提交 ID 无效".into()))?,
        None => match repo.head().ok().and_then(|head| head.target()) {
            Some(target) => target,
            // 尚无提交的仓库里，工作区文件都是未跟踪的新文件，直接按未提交内容归属。
            None => return Ok(buffer.map_or_else(Vec::new, |text| pending_blame(repo, path, text))),
        },
    };
    let mut options = BlameOptions::new();
    options.newest_commit(newest);
    let blame = match repo.blame_file(std::path::Path::new(path), Some(&mut options)) {
        Ok(blame) => blame,
        // 工作区新增（或已暂存但尚未提交）的文件不在 HEAD 的树里，没有可回溯的提交。
        // 有编辑缓冲区时返回整份“未提交”归属；历史预览缺路径仍保留原始错误。
        Err(error) if oid.is_none() && error.code() == git2::ErrorCode::NotFound => {
            return Ok(buffer.map_or_else(Vec::new, |text| pending_blame(repo, path, text)));
        }
        Err(error) => return Err(error.into()),
    };
    if let Some(buffer) = buffer {
        let buffer_blame = blame.blame_buffer(buffer.as_bytes())?;
        return collect_blame(repo, &buffer_blame);
    }
    collect_blame(repo, &blame)
}

/// 没有任何提交记录的文件：缓冲区里的全部行都还是未提交状态。
/// 时间戳取工作区文件的修改时间，让界面能显示“未提交 · 修改于 ...”；拿不到时退回 0。
fn pending_blame(repo: &Repository, path: &str, buffer: &str) -> Vec<FileBlameHunk> {
    let line_count = buffer.lines().count();
    if line_count == 0 {
        return Vec::new();
    }
    let timestamp = repo
        .workdir()
        .and_then(|workdir| std::fs::metadata(workdir.join(path)).ok())
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0);
    vec![FileBlameHunk {
        start_line: 1,
        line_count,
        oid: Oid::zero().to_string(),
        author: "未提交".to_owned(),
        email: String::new(),
        timestamp,
        summary: "工作区尚未提交".to_owned(),
    }]
}

fn collect_blame(repo: &Repository, blame: &git2::Blame<'_>) -> AppResult<Vec<FileBlameHunk>> {
    let mut result: Vec<FileBlameHunk> = Vec::new();
    for hunk in blame.iter() {
        let id = hunk.final_commit_id();
        let pending = id.is_zero();
        // libgit2 切分缓冲区 blame 的 hunk 时不会复制签名，hunk 上的 final_signature
        // 可能为空指针；一律通过提交对象读取作者信息，避免 git2 空指针 panic 终止进程。
        let commit = (!pending)
            .then(|| repo.find_commit(id))
            .and_then(Result::ok);
        let (author, email, timestamp, summary) = match commit {
            Some(commit) => {
                let signature = commit.author();
                (
                    signature.name().unwrap_or("Unknown").to_owned(),
                    signature.email().unwrap_or("").to_owned(),
                    signature.when().seconds(),
                    commit.summary().unwrap_or_default().to_owned(),
                )
            }
            None if pending => (
                "未提交".to_owned(),
                String::new(),
                0,
                "工作区尚未提交".to_owned(),
            ),
            None => ("Unknown".to_owned(), String::new(), 0, String::new()),
        };
        if let Some(last) = result.last_mut() {
            if last.oid == id.to_string()
                && last.start_line + last.line_count == hunk.final_start_line()
            {
                last.line_count += hunk.lines_in_hunk();
                continue;
            }
        }
        result.push(FileBlameHunk {
            start_line: hunk.final_start_line(),
            line_count: hunk.lines_in_hunk(),
            oid: id.to_string(),
            author,
            email,
            timestamp,
            summary,
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::Oid;
    use tempfile::TempDir;

    fn commit_file(
        repo: &Repository,
        parent: Option<Oid>,
        path: &str,
        content: &[u8],
        message: &str,
    ) -> Oid {
        let blob = repo.blob(content).unwrap();
        let mut builder = repo
            .treebuilder(
                parent
                    .and_then(|id| repo.find_commit(id).ok())
                    .and_then(|c| c.tree().ok())
                    .as_ref(),
            )
            .unwrap();
        builder.insert(path, blob, 0o100644).unwrap();
        let tree_id = builder.write().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let signature = git2::Signature::now("History Test", "test@example.com").unwrap();
        let parents: Vec<_> = parent
            .into_iter()
            .map(|id| repo.find_commit(id).unwrap())
            .collect();
        let oid = repo
            .commit(
                Some("HEAD"),
                &signature,
                &signature,
                message,
                &tree,
                &parents.iter().collect::<Vec<_>>(),
            )
            .unwrap();
        oid
    }

    #[test]
    fn lists_file_commits_and_blame_hunks() {
        let temp = TempDir::new().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        let first = commit_file(&repo, None, "a.txt", b"first\nsecond\n", "add file");
        let second = commit_file(
            &repo,
            Some(first),
            "a.txt",
            b"first changed\nsecond\n",
            "change first line",
        );
        let page = read_file_history(&repo, "a.txt", 0, 20).unwrap();
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].commit.oid, second.to_string());
        assert_eq!(page.entries[1].commit.oid, first.to_string());
        let blame = read_file_blame(&repo, Some(&second.to_string()), None, "a.txt").unwrap();
        assert_eq!(blame.len(), 2);
        assert_eq!(blame[0].summary, "change first line");
        assert_eq!(blame[1].summary, "add file");
    }

    #[test]
    fn follows_renames_to_the_previous_path() {
        let temp = TempDir::new().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        let first = commit_file(
            &repo,
            None,
            "old.txt",
            b"a stable file body\n",
            "add old path",
        );
        let blob = repo.blob(b"a stable file body\n").unwrap();
        let mut builder = repo
            .treebuilder(Some(&repo.find_commit(first).unwrap().tree().unwrap()))
            .unwrap();
        builder.remove("old.txt").unwrap();
        builder.insert("new.txt", blob, 0o100644).unwrap();
        let tree = repo.find_tree(builder.write().unwrap()).unwrap();
        let signature = git2::Signature::now("History Test", "test@example.com").unwrap();
        let parent = repo.find_commit(first).unwrap();
        repo.commit(
            Some("HEAD"),
            &signature,
            &signature,
            "rename file",
            &tree,
            &[&parent],
        )
        .unwrap();
        let page = read_file_history(&repo, "new.txt", 0, 20).unwrap();
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[1].path, "old.txt");
    }

    #[test]
    fn buffer_blame_survives_split_hunks_and_empty_buffer() {
        let temp = TempDir::new().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        let first = commit_file(
            &repo,
            None,
            "a.txt",
            b"alpha\nbravo\ncharlie\ndelta\n",
            "add file",
        );
        // 修改中间行会让 libgit2 切分原 hunk；切分出的 hunk 只复制提交 ID 而签名是空指针。
        let blame = read_file_blame(&repo, None, Some("alpha\nbravo edited\ncharlie\ndelta\n"), "a.txt")
            .expect("缓冲区 blame 不应崩溃");
        assert!(!blame.is_empty());
        assert!(
            blame
                .iter()
                .all(|hunk| hunk.author == "History Test" || hunk.author == "未提交"),
            "{blame:?}"
        );
        assert!(
            blame.iter().any(|hunk| {
                hunk.start_line == 3
                    && hunk.line_count == 2
                    && hunk.oid == first.to_string()
                    && hunk.author == "History Test"
            }),
            "{blame:?}"
        );
        assert!(read_file_blame(&repo, None, Some(""), "a.txt").unwrap().is_empty());
    }

    #[test]
    fn untracked_file_blame_marks_every_line_uncommitted() {
        let temp = TempDir::new().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        commit_file(&repo, None, "a.txt", b"a\n", "add");
        std::fs::write(temp.path().join("new.txt"), "one\ntwo\n").unwrap();
        let modified = std::fs::metadata(temp.path().join("new.txt"))
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let blame = read_file_blame(&repo, None, Some("one\ntwo\n"), "new.txt")
            .expect("未跟踪文件不应把 blame 当作错误");
        assert_eq!(blame.len(), 1, "{blame:?}");
        assert_eq!(blame[0].start_line, 1);
        assert_eq!(blame[0].line_count, 2);
        assert_eq!(blame[0].oid, Oid::zero().to_string());
        assert_eq!(blame[0].author, "未提交");
        assert_eq!(blame[0].timestamp, modified);
        assert_eq!(blame[0].summary, "工作区尚未提交");
        // 只读预览（无缓冲区）仍能安静地返回空结果，而不是报错。
        assert!(read_file_blame(&repo, None, None, "new.txt").unwrap().is_empty());
        assert!(read_file_blame(&repo, None, Some(""), "new.txt").unwrap().is_empty());
    }

    #[test]
    fn unborn_head_blame_is_pending_instead_of_error() {
        let temp = TempDir::new().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        std::fs::write(temp.path().join("new.txt"), "one\ntwo").unwrap();
        let blame = read_file_blame(&repo, None, Some("one\ntwo"), "new.txt")
            .expect("尚无提交时打开新文件不应报错");
        assert_eq!(blame.len(), 1, "{blame:?}");
        assert_eq!(blame[0].start_line, 1);
        assert_eq!(blame[0].line_count, 2);
        assert_eq!(blame[0].oid, Oid::zero().to_string());
        assert_eq!(blame[0].author, "未提交");
        assert!(read_file_blame(&repo, None, None, "new.txt").unwrap().is_empty());
    }

    #[test]
    fn missing_path_in_explicit_commit_is_still_an_error() {
        let temp = TempDir::new().unwrap();
        let repo = Repository::init(temp.path()).unwrap();
        let first = commit_file(&repo, None, "a.txt", b"a\n", "add");
        assert!(
            read_file_blame(&repo, Some(&first.to_string()), Some("x\n"), "new.txt").is_err(),
            "历史提交里不存在的路径应继续暴露为错误"
        );
    }
}
