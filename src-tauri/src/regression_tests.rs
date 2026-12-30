//! Regression scenarios use real repositories and local bare remotes.
use crate::{git, history, model::StageArea, operations as ops};
use git2::{Repository, RepositoryInitOptions};
use std::{fs, path::Path, sync::Arc, time::Duration};
// Instant 仅供 `#[cfg(unix)]` 的超时/取消用例使用，Windows 上引入会产生 unused 告警。
#[cfg(unix)]
use std::time::Instant;

struct Fixture {
    dir: tempfile::TempDir,
    repo: Repository,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut options = RepositoryInitOptions::new();
        options.initial_head("main");
        let repo = Repository::init_opts(dir.path(), &options).unwrap();
        {
            let mut config = repo.config().unwrap();
            config.set_str("user.name", "Regression").unwrap();
            config
                .set_str("user.email", "regression@example.com")
                .unwrap();
            config.set_bool("commit.gpgsign", false).unwrap();
            // 测试与开发者全局配置解耦：Windows 的 core.autocrlf 会改写入盘行尾。
            config.set_str("core.autocrlf", "false").unwrap();
            config
                .set_str(
                    "core.hooksPath",
                    &repo.path().join("hooks").to_string_lossy(),
                )
                .unwrap();
        }
        Self { dir, repo }
    }
    fn path(&self) -> &Path {
        self.dir.path()
    }
    fn write(&self, name: &str, text: &str) {
        fs::write(self.path().join(name), text).unwrap();
    }
    fn commit(&self, name: &str, text: &str) -> String {
        self.write(name, text);
        git::stage_all(&self.repo).unwrap();
        git::commit(&self.repo, text.trim()).unwrap().oid
    }
    fn run(&self, args: &[&str]) {
        ops::run_git_cli(self.path(), args).unwrap();
    }
    fn remote(&self, name: &str) -> (tempfile::TempDir, Repository) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init_bare(dir.path()).unwrap();
        self.repo
            .remote(name, dir.path().to_str().unwrap())
            .unwrap();
        (dir, repo)
    }
}

#[test]
fn fetch_distinguishes_default_remote_all_remotes_and_pruning() {
    let local = Fixture::new();
    let initial = local.commit("file.txt", "initial\n");
    let (_origin_dir, _origin) = local.remote("origin");
    let (_upstream_dir, _upstream) = local.remote("upstream");
    ops::publish_branch(&local.repo, Some("origin")).unwrap();
    local.run(&["push", "upstream", "main"]);
    let advanced = local.commit("file.txt", "advanced\n");
    local.run(&["push", "origin", "main"]);
    local.run(&["push", "upstream", "main"]);

    // Make tracking refs stale; obsolete branches no longer exist in either remote.
    let initial_oid = git2::Oid::from_str(&initial).unwrap();
    for remote in ["origin", "upstream"] {
        for branch in ["main", "obsolete"] {
            local
                .repo
                .reference(
                    &format!("refs/remotes/{remote}/{branch}"),
                    initial_oid,
                    true,
                    "stale fixture",
                )
                .unwrap();
        }
    }
    {
        let mut config = local.repo.config().unwrap();
        // Default remote follows the current branch, rather than always choosing origin.
        config.set_str("branch.main.remote", "upstream").unwrap();
        config
            .set_str("branch.main.merge", "refs/heads/main")
            .unwrap();
        config.set_bool("fetch.all", true).unwrap();
        config.set_bool("fetch.prune", true).unwrap();
        config.set_bool("remote.upstream.prune", true).unwrap();
    }
    let target = |name: &str| {
        local
            .repo
            .find_reference(name)
            .unwrap()
            .target()
            .unwrap()
            .to_string()
    };
    ops::fetch(&local.repo, None, false, false).unwrap();
    assert_eq!(target("refs/remotes/upstream/main"), advanced);
    assert_eq!(target("refs/remotes/origin/main"), initial);
    assert!(
        local
            .repo
            .find_reference("refs/remotes/upstream/obsolete")
            .is_ok()
    );

    ops::fetch(&local.repo, None, false, true).unwrap();
    assert!(
        local
            .repo
            .find_reference("refs/remotes/upstream/obsolete")
            .is_err()
    );
    assert!(
        local
            .repo
            .find_reference("refs/remotes/origin/obsolete")
            .is_ok()
    );
    assert_eq!(target("refs/remotes/origin/main"), initial);

    ops::fetch(&local.repo, None, true, false).unwrap();
    assert_eq!(target("refs/remotes/origin/main"), advanced);
    assert!(
        local
            .repo
            .find_reference("refs/remotes/origin/obsolete")
            .is_ok()
    );

    ops::fetch(&local.repo, None, true, true).unwrap();
    assert!(
        local
            .repo
            .find_reference("refs/remotes/origin/obsolete")
            .is_err()
    );
}

#[test]
fn fetch_accepts_an_explicit_remote_and_rejects_conflicting_scope() {
    let local = Fixture::new();
    let oid = local.commit("file.txt", "initial\n");
    let (_origin_dir, _origin) = local.remote("origin");
    let (_upstream_dir, _upstream) = local.remote("upstream");
    local.run(&["push", "origin", "main"]);
    local.run(&["push", "upstream", "main"]);
    local
        .repo
        .find_reference("refs/remotes/origin/main")
        .unwrap()
        .delete()
        .unwrap();
    local
        .repo
        .find_reference("refs/remotes/upstream/main")
        .unwrap()
        .delete()
        .unwrap();
    let error = ops::fetch(&local.repo, Some("upstream"), true, false).unwrap_err();
    assert!(error.to_string().contains("不能同时指定"));
    assert!(
        local
            .repo
            .find_reference("refs/remotes/upstream/main")
            .is_err()
    );
    ops::fetch(&local.repo, Some("upstream"), false, false).unwrap();
    assert_eq!(
        local
            .repo
            .find_reference("refs/remotes/upstream/main")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        oid
    );
    assert!(
        local
            .repo
            .find_reference("refs/remotes/origin/main")
            .is_err()
    );
}

#[test]
fn stash_options_preserve_untracked_files_and_index_as_requested() {
    for (include_untracked, keep_index) in [(false, false), (true, false), (false, true), (true, true)] {
        let local = Fixture::new();
        local.commit("staged.txt", "base\n");
        local.commit("unstaged.txt", "base\n");
        local.write("staged.txt", "staged change\n");
        git::stage_file(&local.repo, "staged.txt").unwrap();
        local.write("unstaged.txt", "unstaged change\n");
        local.write("new.txt", "untracked\n");
        ops::stash_save(
            &local.repo,
            Some("scope test"),
            include_untracked,
            keep_index,
        )
        .unwrap();
        let status = git::read_status(&local.repo).unwrap();
        assert!(status.unstaged.is_empty());
        assert_eq!(status.staged.len(), usize::from(keep_index));
        assert_eq!(local.path().join("new.txt").exists(), !include_untracked);
        assert_eq!(
            fs::read_to_string(local.path().join("unstaged.txt")).unwrap(),
            "base\n"
        );
        assert_eq!(
            fs::read_to_string(local.path().join("staged.txt")).unwrap(),
            if keep_index {
                "staged change\n"
            } else {
                "base\n"
            }
        );
        let stash = local
            .repo
            .find_reference("refs/stash")
            .unwrap()
            .peel_to_commit()
            .unwrap();
        let tree = stash.tree().unwrap();
        let entry = tree.get_path(Path::new("unstaged.txt")).unwrap();
        assert_eq!(
            local.repo.find_blob(entry.id()).unwrap().content(),
            b"unstaged change\n"
        );
        if include_untracked {
            let untracked = stash.parent(2).unwrap().tree().unwrap();
            assert!(untracked.get_path(Path::new("new.txt")).is_ok());
        } else {
            assert_eq!(stash.parent_count(), 2);
        }
    }
}

#[test]
fn publishes_a_local_branch_with_zero_ahead_and_sets_upstream() {
    let local = Fixture::new();
    let first = local.commit("file.txt", "initial\n");
    let (_remote_dir, remote) = local.remote("origin");
    let status = git::read_status(&local.repo).unwrap();
    assert!(status.upstream.is_none());
    assert_eq!(status.ahead, 0);
    assert!(status.has_head);
    ops::publish_branch(&local.repo, None).unwrap();
    assert_eq!(
        remote
            .find_reference("refs/heads/main")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        first
    );
    assert_eq!(
        git::read_status(&local.repo).unwrap().upstream.as_deref(),
        Some("origin/main")
    );
    let second = local.commit("file.txt", "next\n");
    ops::push(&local.repo, None, None, false, false).unwrap();
    assert_eq!(
        remote
            .find_reference("refs/heads/main")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        second
    );
}

#[test]
fn publish_requires_an_explicit_target_when_multiple_remotes_exist() {
    let local = Fixture::new();
    local.commit("file.txt", "initial\n");
    let (_one, origin) = local.remote("origin");
    let (_two, upstream) = local.remote("upstream");
    assert!(
        ops::publish_branch(&local.repo, None)
            .unwrap_err()
            .to_string()
            .contains("多个")
    );
    ops::publish_branch(&local.repo, Some("upstream")).unwrap();
    assert!(origin.find_reference("refs/heads/main").is_err());
    assert!(upstream.find_reference("refs/heads/main").is_ok());
    assert_eq!(
        git::read_status(&local.repo).unwrap().upstream.as_deref(),
        Some("upstream/main")
    );
}

#[test]
fn a_different_name_upstream_is_preserved_until_explicit_publication() {
    let local = Fixture::new();
    let initial = local.commit("file.txt", "initial\n");
    let (_remote_dir, remote) = local.remote("origin");
    ops::publish_branch(&local.repo, None).unwrap();
    local.run(&["checkout", "-b", "feature/new", "origin/main"]);
    let status = git::read_status(&local.repo).unwrap();
    assert_eq!(status.upstream.as_deref(), Some("origin/main"));
    assert!(!status.needs_publish);
    assert_eq!(status.ahead, 0);
    ops::publish_branch(&local.repo, Some("origin")).unwrap();
    let status = git::read_status(&local.repo).unwrap();
    assert!(!status.needs_publish);
    assert_eq!(status.upstream.as_deref(), Some("origin/feature/new"));
    for name in ["main", "feature/new"] {
        assert_eq!(
            remote
                .find_reference(&format!("refs/heads/{name}"))
                .unwrap()
                .target()
                .unwrap()
                .to_string(),
            initial
        );
    }
}

#[test]
fn push_falls_back_to_a_same_name_remote_branch_when_upstream_differs() {
    let local = Fixture::new();
    let initial = local.commit("file.txt", "initial\n");
    let (_remote_dir, remote) = local.remote("origin");
    ops::publish_branch(&local.repo, None).unwrap();
    // 上游是 origin/main，而本地分支叫 feature/new；simple 无法解析推送目标。
    local.run(&["checkout", "-b", "feature/new", "origin/main"]);
    local
        .repo
        .config()
        .unwrap()
        .set_str("push.default", "simple")
        .unwrap();
    let feature = local.commit("feature.txt", "feature change\n");

    let options = crate::remote_sync::options(&local.repo).unwrap();
    assert_eq!(options.pull_branch.as_deref(), Some("main"));
    assert!(options.has_upstream);
    assert_eq!(
        options.push_branch, None,
        "simple 应无法解析异名上游的推送引用"
    );
    let status = git::read_status(&local.repo).unwrap();
    assert_eq!(status.upstream.as_deref(), Some("origin/main"));
    assert_eq!((status.ahead, status.behind), (1, 0));
    assert!(!status.needs_publish);

    ops::push(&local.repo, None, None, false, false).unwrap();

    assert_eq!(
        remote
            .find_reference("refs/heads/feature/new")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        feature
    );
    assert_eq!(
        local
            .repo
            .head()
            .unwrap()
            .peel_to_commit()
            .unwrap()
            .id()
            .to_string(),
        feature
    );
    assert_eq!(
        local
            .repo
            .find_reference("refs/remotes/origin/feature/new")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        feature
    );
    let status = git::read_status(&local.repo).unwrap();
    assert_eq!(status.upstream.as_deref(), Some("origin/feature/new"));
    assert_eq!((status.ahead, status.behind), (0, 0));
    assert!(!status.needs_publish);
    // 回退只发布同名远端分支，不更新异名的上游分支 origin/main。
    assert_eq!(
        remote
            .find_reference("refs/heads/main")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        initial
    );
}

#[test]
fn sync_falls_back_to_a_same_name_remote_branch_when_upstream_differs() {
    let local = Fixture::new();
    let initial = local.commit("file.txt", "initial\n");
    let (_remote_dir, remote) = local.remote("origin");
    ops::publish_branch(&local.repo, None).unwrap();
    // 上游是 origin/main，而本地分支叫 feature/new；simple 无法解析推送目标。
    local.run(&["checkout", "-b", "feature/new", "origin/main"]);
    local
        .repo
        .config()
        .unwrap()
        .set_str("push.default", "simple")
        .unwrap();
    let feature = local.commit("feature.txt", "feature change\n");

    let options = crate::remote_sync::options(&local.repo).unwrap();
    assert_eq!(options.pull_branch.as_deref(), Some("main"));
    assert!(options.has_upstream);
    assert_eq!(
        options.push_branch, None,
        "simple 应无法解析异名上游的推送引用"
    );
    let status = git::read_status(&local.repo).unwrap();
    assert_eq!(status.upstream.as_deref(), Some("origin/main"));
    assert_eq!((status.ahead, status.behind), (1, 0));

    // 远端 main 未前进：fetch + 整合走 up_to_date，随后 push 触发同名回退与上游对齐。
    assert!(ops::sync(&local.repo).unwrap().success);

    assert_eq!(
        remote
            .find_reference("refs/heads/feature/new")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        feature
    );
    assert_eq!(
        local
            .repo
            .find_reference("refs/remotes/origin/feature/new")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        feature
    );
    let status = git::read_status(&local.repo).unwrap();
    assert_eq!(status.upstream.as_deref(), Some("origin/feature/new"));
    assert_eq!((status.ahead, status.behind), (0, 0));
    assert!(!status.needs_publish);
    assert_eq!(
        remote
            .find_reference("refs/heads/main")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        initial
    );
}

#[test]
fn publish_rejects_missing_remote_and_detached_head() {
    let local = Fixture::new();
    let oid = local.commit("file.txt", "initial\n");
    assert!(
        ops::publish_branch(&local.repo, None)
            .unwrap_err()
            .to_string()
            .contains("远程")
    );
    local.run(&["checkout", "--detach", &oid]);
    assert!(
        ops::publish_branch(&local.repo, None)
            .unwrap_err()
            .to_string()
            .contains("detached")
    );
}

#[test]
fn sync_does_not_push_when_rebase_rejects_a_dirty_worktree() {
    let local = Fixture::new();
    let first = local.commit("file.txt", "initial\n");
    let (_remote_dir, remote) = local.remote("origin");
    ops::publish_branch(&local.repo, None).unwrap();
    local.commit("file.txt", "local commit\n");
    local.write("file.txt", "unstaged changes\n");
    let error = ops::sync(&local.repo).unwrap_err().to_string();
    assert!(error.contains("Fetch/整合"), "{error}");
    assert_eq!(
        remote
            .find_reference("refs/heads/main")
            .unwrap()
            .target()
            .unwrap()
            .to_string(),
        first
    );
}

#[test]
fn sync_reports_the_fetch_stage_without_discarding_its_error() {
    let local = Fixture::new();
    local.commit("file.txt", "initial\n");
    local
        .repo
        .remote("origin", local.path().join("missing.git").to_str().unwrap())
        .unwrap();
    let error = ops::sync(&local.repo).unwrap_err().to_string();
    assert!(error.contains("fetch 阶段"), "{error}");
    assert!(error.contains("missing.git"), "{error}");
}

#[test]
fn sync_with_honors_the_requested_pull_strategy() {
    use crate::remote_sync::PullStrategy;

    let local = Fixture::new();
    local.commit("file.txt", "initial\n");
    let (remote_dir, _remote) = local.remote("origin");
    ops::publish_branch(&local.repo, None).unwrap();

    // 另一端向远端推一个提交，本地再提交一个：双方历史分叉。
    let other = tempfile::tempdir().unwrap();
    ops::run_git_cli(
        other.path(),
        &[
            "clone",
            "-b",
            "main",
            remote_dir.path().to_str().unwrap(),
            ".",
        ],
    )
    .unwrap();
    ops::run_git_cli(other.path(), &["config", "user.name", "Other"]).unwrap();
    ops::run_git_cli(other.path(), &["config", "user.email", "other@example.com"]).unwrap();
    // 故意改不同文件：让普通合并能干净整合，失败只可能来自策略差异。
    fs::write(other.path().join("remote.txt"), "remote change\n").unwrap();
    ops::run_git_cli(other.path(), &["add", "remote.txt"]).unwrap();
    ops::run_git_cli(other.path(), &["commit", "-m", "remote commit"]).unwrap();
    ops::run_git_cli(other.path(), &["push", "origin", "HEAD:main"]).unwrap();
    local.commit("file.txt", "local change\n");

    // 仅快进策略必须拒绝分叉历史，并停在整合阶段（证明 strategy 真的传到了整合步骤）。
    let error = ops::sync_with(&local.repo, PullStrategy::FfOnly)
        .unwrap_err()
        .to_string();
    assert!(error.contains("Fetch/整合"), "{error}");

    // 同一状态下改用普通合并应当成功，说明失败来自策略而不是环境。
    ops::sync_with(&local.repo, PullStrategy::Merge).unwrap();
}

#[test]
fn stale_hunk_actions_are_rejected_without_changing_worktree_or_index() {
    let local = Fixture::new();
    let original = (0..30).map(|n| format!("line {n}\n")).collect::<String>();
    local.commit("file.txt", &original);
    let before = original
        .replace("line 2\n", "first change\n")
        .replace("line 25\n", "second change\n");
    local.write("file.txt", &before);
    let shown = git::read_workdir_file_pair(&local.repo, "file.txt", StageArea::Unstaged).unwrap();
    assert_eq!(shown.hunks.len(), 2);
    let after = original.replace("line 25\n", "second change\n");
    local.write("file.txt", &after);
    for reverse in [false, true] {
        let error = git::apply_hunk_checked(
            &local.repo,
            "file.txt",
            0,
            StageArea::Unstaged,
            shown.version_token.as_deref().unwrap(),
            reverse,
        )
        .unwrap_err();
        assert!(error.to_string().contains("刷新"));
        assert_eq!(
            fs::read_to_string(local.path().join("file.txt")).unwrap(),
            after
        );
        assert!(git::read_status(&local.repo).unwrap().staged.is_empty());
    }
    let refreshed =
        git::read_workdir_file_pair(&local.repo, "file.txt", StageArea::Unstaged).unwrap();
    git::apply_hunk_checked(
        &local.repo,
        "file.txt",
        0,
        StageArea::Unstaged,
        refreshed.version_token.as_deref().unwrap(),
        false,
    )
    .unwrap();
    assert_eq!(git::read_status(&local.repo).unwrap().staged.len(), 1);
}

fn merge_conflict() -> Fixture {
    let local = Fixture::new();
    local.commit("file.txt", "base\n");
    local.run(&["checkout", "-b", "feature"]);
    local.commit("file.txt", "feature\n");
    local.run(&["checkout", "main"]);
    local.commit("file.txt", "main\n");
    assert!(ops::run_git_cli(local.path(), &["merge", "--no-edit", "feature"]).is_err());
    local
}

#[test]
fn ordinary_commit_finishes_a_merge_with_both_parents() {
    let local = merge_conflict();
    assert_eq!(
        git::read_status(&local.repo).unwrap().operation.as_deref(),
        Some("merge")
    );
    local.write("file.txt", "resolved\n");
    git::stage_file(&local.repo, "file.txt").unwrap();
    git::commit(&local.repo, "merge resolved").unwrap();
    assert_eq!(
        local
            .repo
            .head()
            .unwrap()
            .peel_to_commit()
            .unwrap()
            .parent_count(),
        2
    );
    assert_eq!(ops::repository_operation(&local.repo), None);
}

#[test]
fn merge_continue_requires_staging_and_clears_operation_state() {
    let local = merge_conflict();
    assert!(ops::continue_operation(&local.repo).is_err());
    local.write("file.txt", "resolved\n");
    git::stage_file(&local.repo, "file.txt").unwrap();
    ops::continue_operation(&local.repo).unwrap();
    assert_eq!(
        local
            .repo
            .head()
            .unwrap()
            .peel_to_commit()
            .unwrap()
            .parent_count(),
        2
    );
    assert_eq!(ops::repository_operation(&local.repo), None);
}

#[test]
fn conflict_merge_tokens_cannot_be_reused_in_another_workspace() {
    let source = merge_conflict();
    let data = git::read_conflict_merge_data(&source.repo, "file.txt").unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let target = Repository::clone(source.path().to_str().unwrap(), target_dir.path()).unwrap();
    target
        .config()
        .unwrap()
        .set_str("user.name", "Regression")
        .unwrap();
    target
        .config()
        .unwrap()
        .set_str("user.email", "regression@example.com")
        .unwrap();
    assert!(
        ops::run_git_cli(target_dir.path(), &["merge", "--no-edit", "origin/feature"]).is_err()
    );
    // Make the worktree bytes identical too: only the repository identity differs.
    fs::copy(
        source.path().join("file.txt"),
        target_dir.path().join("file.txt"),
    )
    .unwrap();
    let other = git::read_conflict_merge_data(&target, "file.txt").unwrap();
    assert_ne!(data.version_token, other.version_token);
    let before = fs::read(target_dir.path().join("file.txt")).unwrap();
    let error = git::apply_conflict_merge_result(
        &target,
        crate::model::ConflictMergeApply {
            path: "file.txt".into(),
            version_token: data.version_token,
            worktree_token: data.worktree_token,
            result_content: Some("wrong workspace\n".into()),
            result_bytes_base64: None,
            stage: false,
        },
    )
    .unwrap_err();
    assert!(error.to_string().contains("merge stages changed"));
    assert_eq!(
        fs::read(target_dir.path().join("file.txt")).unwrap(),
        before
    );
}

#[test]
fn rebase_and_cherry_pick_can_continue_after_conflict_resolution() {
    for command in ["rebase", "cherry-pick"] {
        let local = Fixture::new();
        local.commit("file.txt", "base\n");
        local.run(&["checkout", "-b", "feature"]);
        let feature = local.commit("file.txt", "feature\n");
        local.run(&["checkout", "main"]);
        local.commit("file.txt", "main\n");
        if command == "rebase" {
            local.run(&["checkout", "feature"]);
        }
        let target = if command == "rebase" {
            "main"
        } else {
            &feature
        };
        assert!(ops::run_git_cli(local.path(), &[command, target]).is_err());
        assert!(git::commit(&local.repo, "should not bypass sequencer").is_err());
        assert!(git::amend(&local.repo, "should not amend during an operation").is_err());
        local.write("file.txt", "resolved\n");
        git::stage_file(&local.repo, "file.txt").unwrap();
        ops::continue_operation(&local.repo).unwrap();
        assert_eq!(ops::repository_operation(&local.repo), None);
        assert_eq!(
            fs::read_to_string(local.path().join("file.txt")).unwrap(),
            "resolved\n"
        );
    }
}

#[test]
fn watcher_detects_repeated_edits_and_remote_ref_changes() {
    let local = Fixture::new();
    local.commit("file.txt", "base\n");
    local.write("file.txt", "dirty one\n");
    let first = crate::watcher::fingerprint(&local.repo);
    std::thread::sleep(Duration::from_millis(20));
    local.write("file.txt", "dirty two\n");
    assert_ne!(first, crate::watcher::fingerprint(&local.repo));
    let commit = local.repo.head().unwrap().peel_to_commit().unwrap();
    local
        .repo
        .reference("refs/remotes/origin/main", commit.id(), true, "test")
        .unwrap();
    let before = crate::watcher::fingerprint(&local.repo);
    let sig = local.repo.signature().unwrap();
    let next = local
        .repo
        .commit(
            None,
            &sig,
            &sig,
            "remote",
            &commit.tree().unwrap(),
            &[&commit],
        )
        .unwrap();
    local
        .repo
        .reference("refs/remotes/origin/main", next, true, "test")
        .unwrap();
    assert_ne!(before, crate::watcher::fingerprint(&local.repo));
}

#[test]
fn oversized_untracked_files_are_rejected_before_patch_generation() {
    let local = Fixture::new();
    local.commit("seed.txt", "seed\n");
    fs::File::create(local.path().join("huge.txt"))
        .unwrap()
        .set_len(100 * 1024 * 1024)
        .unwrap();
    let pair = git::read_workdir_file_pair(&local.repo, "huge.txt", StageArea::Untracked).unwrap();
    assert!(pair.truncated);
    assert!(pair.hunks.is_empty());
    assert!(pair.new_content.is_empty());
}

#[test]
fn history_pages_preserve_merge_parents_and_invalidate_when_head_changes() {
    let local = Fixture::new();
    local.commit("base", "base\n");
    local.run(&["checkout", "-b", "feature"]);
    local.commit("feature", "feature\n");
    local.run(&["checkout", "main"]);
    local.commit("main", "main\n");
    local.run(&["merge", "--no-edit", "feature"]);
    let first = history::read_history(&local.repo, 2, 0, None, None).unwrap();
    let second = history::read_history(&local.repo, 2, 2, None, None).unwrap();
    let commits = [first.commits, second.commits].concat();
    assert_eq!(commits.len(), 4);
    let ids: std::collections::HashSet<_> = commits.iter().map(|c| &c.oid).collect();
    assert_eq!(ids.len(), 4);
    assert_eq!(commits[0].parents.len(), 2);
    assert!(commits[0].parents.iter().all(|parent| ids.contains(parent)));
    let newest = local.commit("new", "new\n");
    assert_eq!(
        history::read_history(&local.repo, 2, 0, None, None)
            .unwrap()
            .commits[0]
            .oid,
        newest
    );
}

#[test]
fn catalog_recovers_a_backup_without_destroying_the_corrupt_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("repositories.json");
    let mut catalog = crate::model::RepositoryCatalog::default();
    catalog.create_group("first").unwrap();
    catalog.save_to_file(&path).unwrap();
    catalog.create_group("second").unwrap();
    catalog.save_to_file(&path).unwrap();
    fs::write(&path, "{truncated").unwrap();
    let recovered = crate::model::RepositoryCatalog::load_from_file(&path);
    assert_eq!(recovered.groups[0].name, "first");
    assert!(
        fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().contains("corrupt"))
    );
    assert_eq!(fs::read_to_string(path).unwrap(), "{truncated");
}

#[test]
fn workspace_identity_survives_switching_and_serializes_staging() {
    let a = Fixture::new();
    let b = Fixture::new();
    a.commit("base", "a\n");
    b.commit("base", "b\n");
    let state = Arc::new(crate::state::AppState::new_with_catalog(
        Default::default(),
        None,
    ));
    let a_path = a.path().to_string_lossy().into_owned();
    let b_path = b.path().to_string_lossy().into_owned();
    state
        .open_workspace(a_path.clone(), Repository::open(a.path()).unwrap())
        .unwrap();
    state
        .open_workspace(b_path, Repository::open(b.path()).unwrap())
        .unwrap();
    assert_eq!(state.workspace_path(&a_path).unwrap(), a.path());
    let mut threads = Vec::new();
    for index in 0..12 {
        let path = a_path.clone();
        let state = state.clone();
        let filename = format!("file-{index}");
        a.write(&filename, "change\n");
        threads.push(std::thread::spawn(move || {
            let gate = state.workspace_gate(&path).unwrap();
            let _write = gate.lock().unwrap();
            let repo = Repository::open(state.workspace_path(&path).unwrap()).unwrap();
            git::stage_file(&repo, &filename).unwrap();
        }));
    }
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(git::read_status(&a.repo).unwrap().staged.len(), 12);
    assert!(git::read_status(&b.repo).unwrap().staged.is_empty());
}

#[cfg(unix)]
#[test]
fn opening_a_symlink_alias_reuses_the_canonical_workspace() {
    let local = Fixture::new();
    local.commit("file.txt", "initial\n");
    let aliases = tempfile::tempdir().unwrap();
    let alias = aliases.path().join("alias");
    std::os::unix::fs::symlink(local.path(), &alias).unwrap();
    let state = crate::state::AppState::new_with_catalog(Default::default(), None);
    let first = crate::commands::open_workspace_blocking(
        &state,
        local.path().to_string_lossy().into_owned(),
    )
    .unwrap();
    let second =
        crate::commands::open_workspace_blocking(&state, alias.to_string_lossy().into_owned())
            .unwrap();
    assert_eq!(first.workdir, second.workdir);
    assert_eq!(state.get_open_paths().len(), 1);
    assert_eq!(
        state.workspace_path(&second.workdir).unwrap(),
        local.path().canonicalize().unwrap()
    );
}

#[cfg(unix)]
#[test]
fn commit_honors_hooks_and_does_not_silently_skip_signing() {
    use std::os::unix::fs::PermissionsExt;
    let local = Fixture::new();
    local.commit("file.txt", "initial\n");
    local.write("file.txt", "change\n");
    git::stage_all(&local.repo).unwrap();
    for name in ["pre-commit", "commit-msg"] {
        let path = local.repo.path().join("hooks").join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "#!/bin/sh\necho blocked-by-hook >&2\nexit 1\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(
            git::commit(&local.repo, "blocked")
                .unwrap_err()
                .to_string()
                .contains("blocked-by-hook")
        );
        fs::remove_file(path).unwrap();
    }
    let mut config = local.repo.config().unwrap();
    config.set_bool("commit.gpgsign", true).unwrap();
    config.set_str("gpg.program", "false").unwrap();
    config.set_str("gpg.format", "openpgp").unwrap();
    assert!(git::commit(&local.repo, "must not be unsigned").is_err());
    assert_eq!(
        local
            .repo
            .head()
            .unwrap()
            .peel_to_commit()
            .unwrap()
            .summary(),
        Some("initial")
    );
}

#[cfg(unix)]
#[test]
fn git_timeout_terminates_descendants_that_keep_output_pipes_open() {
    let local = Fixture::new();
    local
        .repo
        .config()
        .unwrap()
        .set_str("alias.hold", "!sh -c 'sleep 10 & wait'")
        .unwrap();
    let start = Instant::now();
    let error = ops::run_git_cli_with_timeout(local.path(), &["hold"], Duration::from_millis(100))
        .unwrap_err();
    assert!(error.to_string().contains("超时"));
    assert!(start.elapsed() < Duration::from_secs(3));
}

#[cfg(unix)]
#[test]
fn cancellation_stops_the_running_process_and_rejects_following_steps() {
    use std::sync::atomic::{AtomicU64, Ordering};
    let local = Fixture::new();
    local
        .repo
        .config()
        .unwrap()
        .set_str("alias.hold", "!sh -c 'sleep 10 & wait'")
        .unwrap();
    let generation = Arc::new(AtomicU64::new(0));
    let worker_generation = generation.clone();
    let path = local.path().to_path_buf();
    let thread = std::thread::spawn(move || {
        let _operation = crate::process::begin_operation(worker_generation, 0).unwrap();
        ops::run_git_cli_with_timeout(&path, &["hold"], Duration::from_secs(20))
    });
    let started = Instant::now();
    while crate::process::cancel_git(local.path()) == 0 {
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "Git process never started"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        thread
            .join()
            .unwrap()
            .unwrap_err()
            .to_string()
            .contains("已取消")
    );
    assert!(started.elapsed() < Duration::from_secs(3));

    let _operation = crate::process::begin_operation(generation.clone(), 0).unwrap();
    generation.fetch_add(1, Ordering::SeqCst);
    assert!(
        ops::run_git_cli(local.path(), &["--version"])
            .unwrap_err()
            .to_string()
            .contains("已取消")
    );
    assert!(crate::process::begin_operation(generation, 0).is_err());
}

#[test]
fn incremental_history_reads_only_the_requested_prefix() {
    let local = Fixture::new();
    local.commit("base", "initial\n");
    let signature = local.repo.signature().unwrap();
    for index in 0..1000 {
        let parent = local.repo.head().unwrap().peel_to_commit().unwrap();
        local
            .repo
            .commit(
                Some("HEAD"),
                &signature,
                &signature,
                &format!("commit {index}"),
                &parent.tree().unwrap(),
                &[&parent],
            )
            .unwrap();
    }
    let first = history::read_history(&local.repo, 10, 0, None, None).unwrap();
    assert_eq!(first.commits.len(), 10);
    assert!(first.has_more);
    assert_eq!(history::visited_commits(&local.repo), 11);
    let second = history::read_history(&local.repo, 10, 10, None, None).unwrap();
    assert_eq!(second.commits.len(), 10);
    assert_eq!(history::visited_commits(&local.repo), 21);
    history::close_readers(local.path().to_str().unwrap());
    assert_eq!(history::visited_commits(&local.repo), 0);
}
