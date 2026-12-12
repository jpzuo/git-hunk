use crate::commands::FilePreviewResult;
use crate::error::{AppError, AppResult};
use git2::{ObjectType, Oid, Repository, Tree};

#[derive(Debug, serde::Serialize)]
pub struct CommitTreeEntry {
    pub name: String,
    pub path: String,
    pub oid: String,
    pub kind: &'static str,
    pub file_mode: i32,
}

fn path_parts(path: &str) -> AppResult<Vec<&str>> {
    if path.is_empty() {
        return Ok(vec![]);
    }
    let parts: Vec<_> = path.split('/').collect();
    if parts
        .iter()
        .any(|part| part.is_empty() || *part == "." || *part == ".." || part.contains('\0'))
    {
        return Err(AppError::InvalidPath(path.into()));
    }
    Ok(parts)
}

fn commit_tree<'a>(repo: &'a Repository, oid: &str) -> AppResult<Tree<'a>> {
    Ok(repo.find_commit(Oid::from_str(oid)?)?.tree()?)
}

// Walk Git tree names directly: no filesystem paths or symlink resolution.
fn directory<'a>(repo: &'a Repository, mut tree: Tree<'a>, parts: &[&str]) -> AppResult<Tree<'a>> {
    for part in parts {
        let id = {
            let entry = tree
                .get_name(part)
                .ok_or_else(|| AppError::InvalidPath((*part).into()))?;
            if entry.kind() != Some(ObjectType::Tree) {
                return Err(AppError::InvalidPath(format!("Not a directory: {part}")));
            }
            entry.id()
        };
        tree = repo.find_tree(id)?;
    }
    Ok(tree)
}

pub fn read_commit_tree(
    repo: &Repository,
    oid: &str,
    path: &str,
) -> AppResult<Vec<CommitTreeEntry>> {
    let parts = path_parts(path)?;
    let tree = directory(repo, commit_tree(repo, oid)?, &parts)?;
    let mut entries = Vec::new();
    for entry in tree.iter() {
        let name = std::str::from_utf8(entry.name_bytes())
            .map_err(|_| AppError::InvalidPath("目录包含非 UTF-8 文件名".into()))?
            .to_owned();
        entries.push(CommitTreeEntry {
            path: if path.is_empty() {
                name.clone()
            } else {
                format!("{path}/{name}")
            },
            name,
            oid: entry.id().to_string(),
            file_mode: entry.filemode(),
            kind: match entry.kind() {
                Some(ObjectType::Tree) => "tree",
                Some(ObjectType::Commit) => "gitlink",
                _ => "blob",
            },
        });
    }
    entries.sort_by(|a, b| {
        (a.kind != "tree")
            .cmp(&(b.kind != "tree"))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}

pub fn read_commit_file_preview(
    repo: &Repository,
    oid: &str,
    path: &str,
) -> AppResult<FilePreviewResult> {
    let parts = path_parts(path)?;
    let (name, parents) = parts
        .split_last()
        .ok_or_else(|| AppError::InvalidPath(path.into()))?;
    let tree = directory(repo, commit_tree(repo, oid)?, parents)?;
    let entry = tree
        .get_name(name)
        .ok_or_else(|| AppError::InvalidPath(path.into()))?;
    if entry.kind() != Some(ObjectType::Blob) {
        return Err(AppError::InvalidPath("该条目不是可预览的文件".into()));
    }
    let blob = repo.find_blob(entry.id())?;
    crate::commands::preview_bytes(path, blob.content(), entry.filemode() == 0o120000)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(repo: &Repository, entries: &[(&str, Oid, i32)]) -> Oid {
        let mut builder = repo.treebuilder(None).unwrap();
        for (name, oid, mode) in entries {
            builder.insert(*name, *oid, *mode).unwrap();
        }
        builder.write().unwrap()
    }

    fn commit(repo: &Repository, tree: Oid, parents: &[Oid]) -> Oid {
        let signature = git2::Signature::now("Snapshot Test", "test@example.com").unwrap();
        let parents: Vec<_> = parents
            .iter()
            .map(|oid| repo.find_commit(*oid).unwrap())
            .collect();
        repo.commit(
            None,
            &signature,
            &signature,
            "snapshot",
            &repo.find_tree(tree).unwrap(),
            &parents.iter().collect::<Vec<_>>(),
        )
        .unwrap()
    }

    #[test]
    fn snapshot_reads_unchanged_deleted_and_renamed_files_without_mutating_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let old = repo.blob(b"historical content\n").unwrap();
        let new = repo.blob(b"newer content\n").unwrap();
        let source = tree(&repo, &[("未变更.ts", old, 0o100644)]);
        let root = tree(
            &repo,
            &[
                ("src", source, 0o040000),
                (".hidden", old, 0o100644),
                ("deleted.txt", old, 0o100644),
                ("before.txt", old, 0o100644),
            ],
        );
        let first = commit(&repo, root, &[]);
        let latest_tree = tree(
            &repo,
            &[
                ("src", source, 0o040000),
                (".hidden", new, 0o100644),
                ("after.txt", old, 0o100644),
            ],
        );
        let latest = commit(&repo, latest_tree, &[first]);
        repo.reference("refs/heads/main", latest, true, "test")
            .unwrap();
        repo.set_head("refs/heads/main").unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        let file = dir.path().join("src/未变更.ts");
        std::fs::write(&file, "workspace content").unwrap();
        let mut index = repo.index().unwrap();
        index
            .add_path(std::path::Path::new("src/未变更.ts"))
            .unwrap();
        index.write().unwrap();
        let index_path = repo.path().join("index");
        let index_before = std::fs::read(&index_path).unwrap();
        let head_before = std::fs::read(repo.path().join("HEAD")).unwrap();

        let entries = read_commit_tree(&repo, &first.to_string(), "").unwrap();
        assert_eq!(entries[0].name, "src");
        assert!(entries.iter().any(|entry| entry.name == ".hidden"));
        let entries = read_commit_tree(&repo, &latest.to_string(), "src").unwrap();
        assert_eq!(entries[0].path, "src/未变更.ts");
        for (oid, path) in [
            (first, "deleted.txt"),
            (first, "before.txt"),
            (latest, "after.txt"),
            (latest, "src/未变更.ts"),
        ] {
            assert_eq!(
                read_commit_file_preview(&repo, &oid.to_string(), path)
                    .unwrap()
                    .text_content
                    .as_deref(),
                Some("historical content\n")
            );
        }
        assert!(read_commit_file_preview(&repo, &latest.to_string(), "deleted.txt").is_err());
        assert!(read_commit_file_preview(&repo, &first.to_string(), "after.txt").is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "workspace content");
        assert_eq!(std::fs::read(index_path).unwrap(), index_before);
        assert_eq!(
            std::fs::read(repo.path().join("HEAD")).unwrap(),
            head_before
        );
        assert_eq!(repo.head().unwrap().target(), Some(latest));
    }

    #[test]
    fn snapshot_uses_root_empty_and_merge_commit_own_trees_and_rejects_bad_paths() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let empty_tree = tree(&repo, &[]);
        let root = commit(&repo, empty_tree, &[]);
        let content = repo.blob(b"merge result").unwrap();
        let merged_tree = tree(&repo, &[("result.txt", content, 0o100644)]);
        let side = commit(&repo, merged_tree, &[root]);
        let empty = commit(&repo, empty_tree, &[root]);
        let merge = commit(&repo, merged_tree, &[empty, side]);
        assert!(
            read_commit_tree(&repo, &root.to_string(), "")
                .unwrap()
                .is_empty()
        );
        assert!(
            read_commit_tree(&repo, &empty.to_string(), "")
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            read_commit_file_preview(&repo, &merge.to_string(), "result.txt")
                .unwrap()
                .text_content
                .as_deref(),
            Some("merge result")
        );
        for path in [
            "../result.txt",
            "/result.txt",
            "./result.txt",
            "result.txt/child",
            "missing",
        ] {
            assert!(read_commit_tree(&repo, &merge.to_string(), path).is_err());
            assert!(read_commit_file_preview(&repo, &merge.to_string(), path).is_err());
        }
        assert!(read_commit_tree(&repo, "not-an-oid", "").is_err());
    }

    #[test]
    fn snapshot_previews_symlink_target_media_and_limits_without_entering_submodules() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let empty_tree = tree(&repo, &[]);
        let submodule = commit(&repo, empty_tree, &[]);
        let link = repo.blob(b"../outside/target.md").unwrap();
        let markdown = repo.blob(b"# historical title").unwrap();
        let image = repo.blob(b"image bytes").unwrap();
        let binary = repo.blob(b"binary\0data").unwrap();
        let big_text = repo.blob(&vec![b'a'; 5 * 1024 * 1024 + 1]).unwrap();
        let big_image = repo.blob(&vec![b'b'; 25 * 1024 * 1024 + 1]).unwrap();
        let root = tree(
            &repo,
            &[
                ("link.md", link, 0o120000),
                ("module", submodule, 0o160000),
                ("README.md", markdown, 0o100644),
                ("image.png", image, 0o100644),
                ("binary.dat", binary, 0o100644),
                ("large.txt", big_text, 0o100644),
                ("large.png", big_image, 0o100644),
            ],
        );
        let oid = commit(&repo, root, &[]).to_string();
        let entries = read_commit_tree(&repo, &oid, "").unwrap();
        let module = entries.iter().find(|entry| entry.name == "module").unwrap();
        assert_eq!(module.kind, "gitlink");
        assert_eq!(module.oid, submodule.to_string());
        assert!(read_commit_tree(&repo, &oid, "module").is_err());
        assert!(read_commit_file_preview(&repo, &oid, "module").is_err());
        let link = read_commit_file_preview(&repo, &oid, "link.md").unwrap();
        assert!(!link.is_markdown);
        assert_eq!(link.text_content.as_deref(), Some("../outside/target.md"));
        assert!(
            read_commit_file_preview(&repo, &oid, "README.md")
                .unwrap()
                .is_markdown
        );
        let image = read_commit_file_preview(&repo, &oid, "image.png").unwrap();
        assert!(image.is_image && image.base64_content.is_some());
        assert!(
            read_commit_file_preview(&repo, &oid, "binary.dat")
                .unwrap()
                .is_binary
        );
        let large_text = read_commit_file_preview(&repo, &oid, "large.txt").unwrap();
        assert!(large_text.is_binary && large_text.text_content.is_none());
        let large_image = read_commit_file_preview(&repo, &oid, "large.png").unwrap();
        assert!(large_image.is_image && large_image.base64_content.is_none());
    }
}
