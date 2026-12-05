//! Real Git activation and an informational replay of the former restore path.
use crate::{
    commands, git,
    model::{RepositoryCatalog, StageArea},
    operations::run_git_cli,
    state::AppState,
};
use git2::Repository;
use std::{fs, path::PathBuf, time::Instant};

fn fixture(count: usize, files: usize) -> (tempfile::TempDir, Vec<PathBuf>) {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("main");
    let repo = Repository::init(&main).unwrap();
    fs::write(main.join("base.txt"), "base\n").unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(std::path::Path::new("base.txt")).unwrap();
    index.write().unwrap();
    let tree_oid = index.write_tree().unwrap();
    let tree = repo.find_tree(tree_oid).unwrap();
    let signature = git2::Signature::now("Startup", "startup@example.com").unwrap();
    repo.commit(Some("HEAD"), &signature, &signature, "initial", &tree, &[])
        .unwrap();
    let mut paths = vec![main.clone()];
    for number in 1..count {
        let path = dir.path().join(format!("linked-{number}"));
        run_git_cli(
            &main,
            &[
                "worktree",
                "add",
                "-b",
                &format!("topic-{number}"),
                path.to_str().unwrap(),
            ],
        )
        .unwrap();
        paths.push(path);
    }
    for path in &paths {
        for number in 0..files {
            fs::write(
                path.join(format!("untracked-{number}.txt")),
                "untracked line\n".repeat(512),
            )
            .unwrap();
        }
    }
    (dir, paths)
}

#[test]
fn lightweight_activation_preserves_worktree_identity_and_reads_status_only_on_request() {
    let (_dir, paths) = fixture(2, 3);
    let mut catalog = RepositoryCatalog::default();
    catalog.touch_repo(
        paths[1].to_str().unwrap(),
        Some("Linked alias".into()),
        Some("Project".into()),
    );
    let state = AppState::new_with_catalog(catalog, None);
    let info =
        commands::activate_workspace_blocking(&state, paths[1].to_string_lossy().into_owned())
            .unwrap();
    assert_eq!(state.get_open_paths(), vec![info.workdir.clone()]);
    assert_eq!(info.summary.name, "Linked alias");
    assert_eq!(info.summary.has_changes, None);
    assert!(!state.ready_for_poll(&info.workdir));
    let repo = Repository::open(&info.workdir).unwrap();
    let status = git::read_status_basic(&repo).unwrap();
    assert_eq!(status.repository_id, info.repository_id);
    assert!(!status.details_loaded);
    assert_eq!(status.untracked.len(), 3);
    state.cache_status(&status).unwrap();
    assert_eq!(
        state.workspace_summaries().unwrap()[0].has_changes,
        Some(true)
    );
    let diff = git::read_file_diff(&repo, "untracked-0.txt", StageArea::Untracked).unwrap();
    assert_eq!(diff.additions, 512);
    // The other worktree has remained unopened throughout.
    assert_eq!(state.get_open_paths().len(), 1);
}

#[test]
fn restore_path_timing_one_ten_and_large_workspaces() {
    for (count, files) in [(1, 30), (10, 30), (10, 500)] {
        let (_dir, paths) = fixture(count, files);
        let legacy = AppState::new_with_catalog(Default::default(), None);
        let start = Instant::now();
        for path in &paths {
            let discovered = git::discover(path.to_str().unwrap()).unwrap();
            drop(discovered);
            commands::open_workspace_blocking(&legacy, path.to_string_lossy().into_owned())
                .unwrap();
        }
        let active = paths.last().unwrap();
        legacy.switch_workspace(active.to_str().unwrap()).unwrap();
        git::read_status(&Repository::open(active).unwrap()).unwrap();
        for path in &paths {
            git::read_status(&Repository::open(path).unwrap()).unwrap();
        }
        let legacy_ms = start.elapsed().as_secs_f64() * 1000.;

        let restored = AppState::new_with_catalog(Default::default(), None);
        let start = Instant::now();
        let info =
            commands::activate_workspace_blocking(&restored, active.to_string_lossy().into_owned())
                .unwrap();
        let identity_ms = start.elapsed().as_secs_f64() * 1000.;
        let status = git::read_status_basic(&Repository::open(&info.workdir).unwrap()).unwrap();
        restored.cache_status(&status).unwrap();
        let available_ms = start.elapsed().as_secs_f64() * 1000.;
        assert_eq!(restored.workspace_summaries().unwrap().len(), 1);
        assert_eq!(status.untracked.len(), files);
        println!(
            "STARTUP_SAMPLE workspaces={count} untracked_per_workspace={files} legacy_replay_ms={legacy_ms:.2} identity_ms={identity_ms:.2} active_status_ms={available_ms:.2} legacy_status_reads={} optimized_status_reads=1",
            2 * count + 1
        );
    }
}
