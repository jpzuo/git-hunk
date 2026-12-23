//! Stash 详情与文件对的读取测试（包含第三父提交中的未跟踪文件）。

use std::fs;

use git2::Repository;

use crate::{git, history, model::FileStatus, operations};

fn setup_repo() -> (tempfile::TempDir, Repository, String) {
    let dir = tempfile::tempdir().unwrap();
    let repo = Repository::init(dir.path()).unwrap();
    {
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Stash Test").unwrap();
        config.set_str("user.email", "stash@example.com").unwrap();
    }
    fs::write(dir.path().join("tracked.txt"), "base\n").unwrap();
    fs::write(dir.path().join("staged.txt"), "old staged\n").unwrap();
    git::stage_all(&repo).unwrap();
    let initial = git::commit(&repo, "initial").unwrap().oid;
    (dir, repo, initial)
}

fn stash_head(repo: &mut Repository) -> String {
    operations::list_stashes(repo).unwrap().remove(0).oid
}

#[test]
fn stash_detail_lists_untracked_added_files_and_reads_their_pairs() {
    let (dir, mut repo, initial) = setup_repo();
    let root = dir.path();

    fs::write(root.join("tracked.txt"), "base\nchanged\n").unwrap();
    fs::write(root.join("staged-new.txt"), "staged addition\n").unwrap();
    git::stage_file(&repo, "staged-new.txt").unwrap();
    fs::write(root.join("new.txt"), "alpha\nbeta\n").unwrap();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join("docs/guide.md"), "one\ntwo\nthree\n").unwrap();
    fs::write(root.join("image.bin"), [0u8, 1, 2, 3]).unwrap();

    operations::stash_save(&repo, Some("with untracked"), true, false).unwrap();
    let stash_oid = stash_head(&mut repo);
    let detail = history::read_stash_detail(&repo, &stash_oid).unwrap();
    assert_eq!(detail.oid, stash_oid);
    assert_eq!(detail.parents.len(), 3);
    assert_eq!(detail.file_count, detail.files.len());
    assert_eq!(
        detail.additions,
        detail.files.iter().map(|file| file.additions).sum::<u32>()
    );
    assert_eq!(
        detail.deletions,
        detail.files.iter().map(|file| file.deletions).sum::<u32>()
    );

    let paths: Vec<&str> = detail.files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(
        paths,
        vec![
            "docs/guide.md",
            "image.bin",
            "new.txt",
            "staged-new.txt",
            "tracked.txt",
        ]
    );
    let untracked = detail.files.iter().find(|file| file.path == "new.txt").unwrap();
    assert_eq!(untracked.status, FileStatus::Added);
    assert!(!untracked.binary);
    assert_eq!((untracked.additions, untracked.deletions), (2, 0));
    let nested = detail.files.iter().find(|file| file.path == "docs/guide.md").unwrap();
    assert_eq!(nested.status, FileStatus::Added);
    assert_eq!((nested.additions, nested.deletions), (3, 0));
    let staged = detail.files.iter().find(|file| file.path == "staged-new.txt").unwrap();
    assert_eq!(staged.status, FileStatus::Added);
    let binary = detail.files.iter().find(|file| file.path == "image.bin").unwrap();
    assert!(binary.binary);
    assert_eq!(binary.status, FileStatus::Added);
    let tracked = detail.files.iter().find(|file| file.path == "tracked.txt").unwrap();
    assert_eq!(tracked.status, FileStatus::Modified);
    assert_eq!((tracked.additions, tracked.deletions), (1, 0));

    let pair = history::read_stash_file_pair(&repo, &stash_oid, "new.txt").unwrap();
    assert_eq!(pair.path, "new.txt");
    assert_eq!(pair.status, FileStatus::Added);
    assert!(!pair.old_exists);
    assert!(pair.new_exists);
    assert_eq!(pair.old_content, "");
    assert_eq!(pair.new_content, "alpha\nbeta\n");
    assert_eq!((pair.additions, pair.deletions), (2, 0));
    assert!(!pair.hunks.is_empty());
    assert!(!pair.binary && !pair.truncated);

    let nested_pair = history::read_stash_file_pair(&repo, &stash_oid, "docs/guide.md").unwrap();
    assert!(!nested_pair.old_exists);
    assert_eq!(nested_pair.new_content, "one\ntwo\nthree\n");
    assert_eq!(nested_pair.additions, 3);

    let binary_pair = history::read_stash_file_pair(&repo, &stash_oid, "image.bin").unwrap();
    assert!(binary_pair.binary);
    assert!(binary_pair.new_exists);
    assert_eq!(binary_pair.new_content, "");
    assert!(binary_pair.hunks.is_empty());

    let tracked_pair = history::read_stash_file_pair(&repo, &stash_oid, "tracked.txt").unwrap();
    assert_eq!(tracked_pair.status, FileStatus::Modified);
    assert_eq!(tracked_pair.old_content, "base\n");
    assert_eq!(tracked_pair.new_content, "base\nchanged\n");

    let staged_pair =
        history::read_stash_file_pair(&repo, &stash_oid, "staged-new.txt").unwrap();
    assert_eq!(staged_pair.status, FileStatus::Added);
    assert!(!staged_pair.old_exists);
    assert_eq!(staged_pair.new_content, "staged addition\n");

    assert!(history::read_stash_file_pair(&repo, &stash_oid, "missing.txt").is_err());
    // 普通提交不是 Stash：专用读取接口拒绝把它当成含第三父提交的储藏。
    assert!(history::read_stash_detail(&repo, &initial).is_err());
}

#[test]
fn stash_detail_without_untracked_has_no_extra_files() {
    let (dir, mut repo, initial) = setup_repo();
    fs::write(dir.path().join("tracked.txt"), "changed\n").unwrap();
    fs::write(dir.path().join("left-alone.txt"), "stay in workdir\n").unwrap();

    operations::stash_save(&repo, Some("tracked only"), false, false).unwrap();
    let stash_oid = stash_head(&mut repo);
    let detail = history::read_stash_detail(&repo, &stash_oid).unwrap();
    assert_eq!(detail.parents.len(), 2);
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "tracked.txt");
    assert!(history::read_stash_file_pair(&repo, &stash_oid, "left-alone.txt").is_err());

    // 普通提交仍只比较第一父提交，详情接口不受专用 Stash 规则影响。
    let commit_detail = history::read_commit_detail(&repo, &initial).unwrap();
    assert_eq!(commit_detail.files.len(), 2);
}
