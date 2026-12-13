//! History scopes, filtering, statistics and pagination tests.

fn create_history_test_repo() -> (std::path::PathBuf, git2::Repository) {
    let base = std::env::temp_dir();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = base.join(format!("git-hunk-hist-{}-{}", std::process::id(), nanos));
    std::fs::create_dir_all(&dir).unwrap();
    let repo = git2::Repository::init(&dir).unwrap();
    (dir, repo)
}

fn make_commit(
    repo: &git2::Repository,
    author_name: &str,
    author_email: &str,
    message: &str,
    time_offset: i64,
    parents: &[git2::Oid],
) -> git2::Oid {
    let workdir = repo.workdir().unwrap();
    let file_path = workdir.join("log.txt");
    std::fs::write(&file_path, format!("{message}\n")).unwrap();
    let mut idx = repo.index().unwrap();
    idx.add_path(std::path::Path::new("log.txt")).unwrap();
    idx.write().unwrap();
    let tree_oid = idx.write_tree().unwrap();
    let tree = repo.find_tree(tree_oid).unwrap();

    let time = git2::Time::new(1_700_000_000 + time_offset, 0);
    let sig = git2::Signature::new(author_name, author_email, &time).unwrap();
    let parent_commits: Vec<git2::Commit> = parents
        .iter()
        .map(|id| repo.find_commit(*id).unwrap())
        .collect();
    let parent_refs: Vec<&git2::Commit> = parent_commits.iter().collect();

    repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parent_refs)
        .unwrap()
}

#[test]
fn commit_statistics_follows_history_scope_and_counts_shared_commits_once() {
    use crate::history::commit_statistics;
    let dir = tempfile::tempdir().unwrap();
    let repo = git2::Repository::init(dir.path()).unwrap();
    let all = |branch| commit_statistics(&repo, branch, "", None, None, || false).unwrap();
    assert!(all("HEAD").is_empty());
    let root = make_commit(&repo, "A", "A@example.com", "one\ntwo", 1, &[]);
    let base = repo.find_commit(root).unwrap();
    repo.branch("side", &base, false).unwrap();
    let main = make_commit(&repo, "Alice", "a@example.com", "one", 2, &[root]);
    repo.set_head("refs/heads/side").unwrap();
    let side = make_commit(&repo, "Alice", "b@example.com", "three", 3, &[root]);
    assert_eq!(all("HEAD").len(), 2);
    let rows = all("__ALL__");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].email, "a@example.com");
    assert_eq!(
        (rows[0].commits, rows[0].additions, rows[0].deletions),
        (2, 2, 1)
    );
    assert_eq!(
        (rows[1].commits, rows[1].additions, rows[1].deletions),
        (1, 1, 2)
    );

    make_commit(&repo, "Bob", "b@example.com", "merge", 4, &[side, main]);
    let merged = all("side");
    assert_eq!(merged.iter().map(|r| r.commits).sum::<usize>(), 4);
    assert_eq!(merged.iter().map(|r| r.additions).sum::<usize>(), 3);
    assert_eq!(merged.iter().map(|r| r.deletions).sum::<usize>(), 3);
}

#[test]
fn commit_statistics_ignores_binary_content_and_pure_renames() {
    let dir = tempfile::tempdir().unwrap();
    let repo = git2::Repository::init(dir.path()).unwrap();
    let root = make_commit(&repo, "A", "a@example.com", "first\nsecond", 1, &[]);
    let parent = repo.find_commit(root).unwrap();
    let text = parent.tree().unwrap().get_name("log.txt").unwrap().id();
    let binary = repo.blob(b"\0binary\ncontent\n").unwrap();
    let mut builder = repo.treebuilder(None).unwrap();
    builder.insert("renamed.txt", text, 0o100644).unwrap();
    builder.insert("asset.bin", binary, 0o100644).unwrap();
    let tree = repo.find_tree(builder.write().unwrap()).unwrap();
    let sig = git2::Signature::now("A", "a@example.com").unwrap();
    repo.commit(Some("HEAD"), &sig, &sig, "rename", &tree, &[&parent])
        .unwrap();
    let rows = crate::history::commit_statistics(&repo, "HEAD", "", None, None, || false).unwrap();
    assert_eq!(
        (rows[0].commits, rows[0].additions, rows[0].deletions),
        (2, 2, 0)
    );
}

#[test]
fn commit_statistics_filters_before_diff_and_supports_cancellation() {
    use crate::history::commit_statistics;
    let dir = tempfile::tempdir().unwrap();
    let repo = git2::Repository::init(dir.path()).unwrap();
    let root = make_commit(&repo, "A", "a@example.com", "base", 1, &[]);
    let next = make_commit(&repo, "B", "b@example.com", "fix", 2, &[root]);
    make_commit(&repo, "C", "c@example.com", "fix again", 3, &[next]);
    let rows = commit_statistics(
        &repo,
        "HEAD",
        " FIX ",
        Some(1_700_000_002),
        Some(1_700_000_003),
        || false,
    )
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "B");
    assert_eq!((rows[0].additions, rows[0].deletions), (1, 1));
    assert!(
        commit_statistics(&repo, "HEAD", "base", Some(1_700_000_002), None, || false)
            .unwrap()
            .is_empty()
    );
    assert!(commit_statistics(&repo, "HEAD", "", Some(2), Some(1), || false).is_err());
    assert!(commit_statistics(&repo, "HEAD", "", None, None, || true).is_err());
}

#[test]
fn commit_statistics_keeps_complete_results_when_commit_times_are_not_monotonic() {
    use crate::history::commit_statistics;
    let dir = tempfile::tempdir().unwrap();
    let repo = git2::Repository::init(dir.path()).unwrap();

    // The child is newer in topology but has an older author timestamp than its parent.
    // The date filter must still visit the child instead of stopping after the parent.
    let parent = make_commit(&repo, "Parent", "parent@example.com", "parent", 300, &[]);
    let child = make_commit(&repo, "Child", "child@example.com", "child", 200, &[parent]);
    let rows = commit_statistics(
        &repo,
        "HEAD",
        "",
        Some(1_700_000_150),
        Some(1_700_000_250),
        || false,
    )
    .unwrap();
    assert_eq!(rows.iter().map(|row| row.commits).sum::<usize>(), 1);
    assert_eq!(child, repo.head().unwrap().target().unwrap());
}

#[test]
fn read_history_filters_beyond_first_page_with_pagination() {
    let (_dir, repo) = create_history_test_repo();

    // 构造 10 个按时间递增的提交；最早期几条包含特殊作者、正文、tag 和哈希
    let c0 = make_commit(
        &repo,
        "Alice",
        "alice@example.com",
        "init: legacy target commit\n\nbody ticket-999",
        1,
        &[],
    );
    let c1 = make_commit(
        &repo,
        "Bob",
        "bob@example.com",
        "feat: match-item 1",
        2,
        &[c0],
    );
    let c2 = make_commit(
        &repo,
        "Bob",
        "bob@example.com",
        "feat: match-item 2",
        3,
        &[c1],
    );
    let mut prev = c2;
    for i in 3..9 {
        prev = make_commit(
            &repo,
            "Charlie",
            "charlie@example.com",
            &format!("chore: filler {i}"),
            i + 1,
            &[prev],
        );
    }
    let c9 = make_commit(
        &repo,
        "Bob",
        "bob@example.com",
        "feat: match-item 3",
        12,
        &[prev],
    );

    // 在早期提交 c0 上挂标签
    let c0_obj = repo.find_object(c0, None).unwrap();
    let tag_sig = git2::Signature::now("Alice", "alice@example.com").unwrap();
    repo.tag("v1.0-special", &c0_obj, &tag_sig, "release tag", false)
        .unwrap();

    // 创建一个独立分支上的提交，验证 "__ALL__" 与分支范围联合筛选
    let branch_head = repo.find_commit(c2).unwrap();
    repo.branch("feature/extra", &branch_head, false).unwrap();
    repo.set_head("refs/heads/feature/extra").unwrap();
    let _side = make_commit(
        &repo,
        "SideDev",
        "side@example.com",
        "fix: side branch only",
        20,
        &[c2],
    );
    // 切回主分支（默认 init 分支指向 c9）
    let main_ref = repo
        .branches(Some(git2::BranchType::Local))
        .unwrap()
        .flatten()
        .map(|(b, _)| b.name().unwrap().unwrap().to_string())
        .find(|n| n != "feature/extra")
        .unwrap();
    let main_commit = repo.find_commit(c9).unwrap();
    repo.branch(&main_ref, &main_commit, true).unwrap();
    repo.set_head(&format!("refs/heads/{main_ref}")).unwrap();

    // 1. 第一页 limit=2 时未命中任何 Bob，但搜索 "match-item"（共 3 条，其中两条在第 7/8 位）必须直接从第 1 页返回 2 条且 has_more=true
    let p1 = crate::history::read_history(&repo, 2, 0, Some("HEAD"), Some("MATCH-ITEM")).unwrap();
    assert_eq!(p1.commits.len(), 2);
    assert!(p1.has_more);
    assert_eq!(p1.commits[0].summary, "feat: match-item 3");
    assert_eq!(p1.commits[1].summary, "feat: match-item 2");

    // 2. 滚动翻页获取剩余第 3 条命中
    let p2 = crate::history::read_history(&repo, 2, 2, Some("HEAD"), Some("match-item")).unwrap();
    assert_eq!(p2.commits.len(), 1);
    assert!(!p2.has_more);
    assert_eq!(p2.commits[0].summary, "feat: match-item 1");

    // 3. 验证可跨过首页（limit=2）命中第 10 条（最早期提交）：按正文、作者名、Tag 名、短 SHA（大写）搜索
    let c0_short_upper: String = c0
        .to_string()
        .chars()
        .take(7)
        .collect::<String>()
        .to_uppercase();
    for query in [
        "ticket-999",
        "alice",
        "v1.0-special",
        c0_short_upper.as_str(),
    ] {
        let hit = crate::history::read_history(&repo, 2, 0, Some("HEAD"), Some(query)).unwrap();
        assert_eq!(hit.commits.len(), 1, "query `{query}` 应命中早期提交 c0");
        assert_eq!(hit.commits[0].oid, c0.to_string());
    }

    // 4. 分支范围联动：HEAD 看不到 feature/extra 上的提交，切换到 "__ALL__" 后可检索到
    let head_side =
        crate::history::read_history(&repo, 10, 0, Some("HEAD"), Some("SideDev")).unwrap();
    assert!(head_side.commits.is_empty());
    let all_side =
        crate::history::read_history(&repo, 10, 0, Some("__ALL__"), Some("SideDev")).unwrap();
    assert_eq!(all_side.commits.len(), 1);
    assert_eq!(all_side.commits[0].summary, "fix: side branch only");
}

#[test]
fn history_cancellable_stops_revwalk() {
    let (_dir, repo) = create_history_test_repo();
    let mut prev = make_commit(&repo, "Dev", "dev@example.com", "init", 1, &[]);
    for i in 2..=150 {
        prev = make_commit(
            &repo,
            "Dev",
            "dev@example.com",
            &format!("commit {i}"),
            i,
            &[prev],
        );
    }

    let cancelled = crate::history::read_history_cancellable(
        &repo,
        50,
        0,
        Some("HEAD"),
        Some("commit"),
        || true,
    )
    .unwrap();
    assert!(cancelled.commits.is_empty());
    assert!(!cancelled.has_more);
}

#[test]
fn list_pages_have_no_graph_fields_and_preserve_linear_history() {
    let dir = tempfile::tempdir().unwrap();
    let repo = git2::Repository::init(dir.path()).unwrap();
    let mut parent = make_commit(&repo, "Dev", "dev@example.com", "root", 1, &[]);
    for i in 2..=100 {
        parent = make_commit(
            &repo,
            "Dev",
            "dev@example.com",
            &format!("commit {i}"),
            i,
            &[parent],
        );
    }
    let page = crate::history::read_history(&repo, 100, 0, None, None).unwrap();
    assert_eq!(page.commits.len(), 100);
    assert!(!page.has_more);
    let value = serde_json::to_value(&page).unwrap();
    assert!(value.get("lane_count").is_none());
    for commit in value["commits"].as_array().unwrap() {
        for field in ["lane", "segments", "merge_lanes"] {
            assert!(commit.get(field).is_none());
        }
    }
    let compact_bytes = serde_json::to_vec(&value).unwrap().len();
    // Exact legacy graph representation for a linear history: one vertical segment until the root.
    let mut legacy = value.clone();
    legacy["lane_count"] = serde_json::json!(1);
    for commit in legacy["commits"].as_array_mut().unwrap() {
        commit["lane"] = serde_json::json!(0);
        commit["merge_lanes"] = serde_json::json!([]);
        commit["segments"] = if commit["parents"].as_array().unwrap().is_empty() {
            serde_json::json!([])
        } else {
            serde_json::json!([{"from_lane": 0, "to_lane": 0}])
        };
    }
    let legacy_bytes = serde_json::to_vec(&legacy).unwrap().len();
    assert!(compact_bytes < legacy_bytes);
    eprintln!(
        "HISTORY_PAYLOAD commits=100 before_bytes={legacy_bytes} after_bytes={compact_bytes}"
    );
    crate::history::close_readers(dir.path().to_str().unwrap());
}
