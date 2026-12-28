//! Versioned, workspace-only UTF-8 document I/O. Saving never touches the index.
use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::{io::Write, path::{Component, Path, PathBuf}};

const LIMIT: usize = 5 * 1024 * 1024;
#[derive(Debug, Serialize)]
pub struct TextDocument {
    pub path: String,
    pub content: Option<String>,
    pub version: String,
    pub exists: bool,
    pub read_only_reason: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct SaveResult {
    pub saved: bool,
    pub document: TextDocument,
}
/// 另存为冲突原因：目标已存在（未允许覆盖），或在获准覆盖后、写入前被外部修改/删除。
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SaveAsConflict {
    Exists,
    Changed,
}
#[derive(Debug, Serialize)]
pub struct SaveAsResult {
    pub saved: bool,
    pub conflict: Option<SaveAsConflict>,
    pub document: TextDocument,
}
fn target(root: &Path, path: &str) -> AppResult<PathBuf> {
    let rel = Path::new(path);
    if rel.as_os_str().is_empty() || rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_)))
        || path.replace('\\', "/").split('/').any(|p| p.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".git") || p.contains(':')) {
        return Err(AppError::InvalidPath("文件路径不在可编辑工作区内".into()));
    }
    let root = root.canonicalize()?;
    let mut at = root.clone();
    for part in rel.components() {
        at.push(part);
        match std::fs::symlink_metadata(&at) {
            Ok(meta) if meta.file_type().is_symlink() => return Err(AppError::InvalidPath("符号链接不支持内置编辑".into())),
            Ok(_) => {},
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && at == root.join(rel) => {},
            Err(e) => return Err(e.into()),
        }
    }
    if !at.parent().ok_or_else(|| AppError::InvalidPath(path.into()))?.canonicalize()?.starts_with(&root) {
        return Err(AppError::InvalidPath("文件位于工作区之外".into()));
    }
    Ok(at)
}
pub fn read(root: &Path, path: &str) -> AppResult<TextDocument> {
    let at = target(root, path)?;
    let meta = match at.metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(TextDocument { path: path.into(), content: None, version: "missing".into(), exists: false, read_only_reason: None }),
        Err(e) => return Err(e.into()),
    };
    if !meta.is_file() { return Err(AppError::InvalidPath("只能编辑普通文件".into())); }
    let ext = at.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_ascii_lowercase();
    if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "svg" | "avif") {
        return Ok(TextDocument { path: path.into(), content: None, version: "image".into(), exists: true, read_only_reason: Some("图片文件使用预览或外部应用打开".into()) });
    }
    let mut reason = if meta.permissions().readonly() { Some("文件为只读或无写入权限".into()) } else { None };
    if meta.len() > LIMIT as u64 {
        return Ok(TextDocument { path: path.into(), content: None, version: "oversized".into(), exists: true, read_only_reason: Some("文件超过内置编辑上限（5 MiB）".into()) });
    }
    let bytes = std::fs::read(at)?;
    let version = git2::Oid::hash_object(git2::ObjectType::Blob, &bytes)?.to_string();
    let content = if bytes.contains(&0) { None } else { String::from_utf8(bytes).ok() };
    if content.is_none() { reason = Some("二进制或非 UTF-8 文件不支持内置编辑".into()); }
    Ok(TextDocument { path: path.into(), content, version, exists: true, read_only_reason: reason })
}
pub fn save(root: &Path, path: &str, content: &str, expected: &str, recreate: bool) -> AppResult<SaveResult> {
    if content.len() > LIMIT || content.contains('\0') { return Err(AppError::State("保存内容超出文本编辑范围".into())); }
    let current = read(root, path)?;
    if current.version != expected || (!current.exists && !recreate) { return Ok(SaveResult { saved: false, document: current }); }
    if let Some(reason) = current.read_only_reason { return Err(AppError::State(reason)); }
    let at = target(root, path)?;
    let mut temporary = tempfile::NamedTempFile::new_in(at.parent().unwrap())?;
    temporary.write_all(content.as_bytes())?;
    if current.exists { temporary.as_file().set_permissions(at.metadata()?.permissions())?; }
    temporary.as_file().sync_all()?;
    // Revalidate immediately before replacement, including links and external writes.
    if read(root, path)?.version != expected { return Ok(SaveResult { saved: false, document: read(root, path)? }); }
    if current.exists { temporary.persist(&at).map_err(|e| AppError::Io(e.error))?; }
    else { temporary.persist_noclobber(&at).map_err(|e| AppError::Io(e.error))?; }
    Ok(SaveResult { saved: true, document: TextDocument { path: path.into(), content: Some(content.into()),
        version: git2::Oid::hash_object(git2::ObjectType::Blob, content.as_bytes())?.to_string(), exists: true, read_only_reason: None } })
}

/// 把内存中的文本另存到工作区相对路径。
///
/// - `overwrite == false`：目标已存在时不做任何写入，返回 `conflict = Some(Exists)` 与磁盘现状。
/// - `overwrite == true`：目标已存在时先读取其版本，写入前再次校验；期间被外部修改/删除则返回
///   `conflict = Some(Changed)`，不会无提示地覆盖并发修改。目标原本不存在时仍使用原子不覆盖写入，
///   保存期间冒出的同名文件返回 `Exists` 冲突而不是被覆盖。
/// - 无论哪种模式，写入都先落到同目录临时文件并 `sync_all`，再原子发布；失败不会留下半截目标文件。
pub fn save_as(root: &Path, path: &str, content: &str, overwrite: bool) -> AppResult<SaveAsResult> {
    if content.len() > LIMIT || content.contains('\0') { return Err(AppError::State("保存内容超出文本编辑范围".into())); }
    let at = target(root, path)?;
    let current = read(root, path)?;
    if current.exists {
        if !overwrite {
            return Ok(SaveAsResult { saved: false, conflict: Some(SaveAsConflict::Exists), document: current });
        }
        if let Some(reason) = current.read_only_reason { return Err(AppError::State(reason)); }
    }
    let mut temporary = tempfile::NamedTempFile::new_in(at.parent().unwrap())?;
    temporary.write_all(content.as_bytes())?;
    if current.exists { temporary.as_file().set_permissions(at.metadata()?.permissions())?; }
    temporary.as_file().sync_all()?;
    // Revalidate immediately before publishing: another writer may have created, modified or removed the target.
    let latest = read(root, path)?;
    if current.exists {
        if latest.version != current.version {
            return Ok(SaveAsResult { saved: false, conflict: Some(SaveAsConflict::Changed), document: latest });
        }
        temporary.persist(&at).map_err(|error| AppError::Io(error.error))?;
    } else {
        if latest.exists {
            return Ok(SaveAsResult { saved: false, conflict: Some(SaveAsConflict::Exists), document: latest });
        }
        if let Err(error) = temporary.persist_noclobber(&at) {
            if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                return Ok(SaveAsResult { saved: false, conflict: Some(SaveAsConflict::Exists), document: read(root, path)? });
            }
            return Err(AppError::Io(error.error));
        }
    }
    Ok(SaveAsResult { saved: true, conflict: None, document: TextDocument { path: path.into(), content: Some(content.into()),
        version: git2::Oid::hash_object(git2::ObjectType::Blob, content.as_bytes())?.to_string(), exists: true, read_only_reason: None } })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip_and_version_conflict() {
        let dir = tempfile::tempdir().unwrap();
        for content in ["", "中文\n", "\u{feff}a\r\nb\nlast", "a\r\n"] {
            std::fs::write(dir.path().join("a.txt"), content).unwrap();
            let doc = read(dir.path(), "a.txt").unwrap();
            assert_eq!(doc.content.as_deref(), Some(content));
            let next = format!("{content}修改");
            assert!(save(dir.path(), "a.txt", &next, &doc.version, false).unwrap().saved);
            assert_eq!(std::fs::read_to_string(dir.path().join("a.txt")).unwrap(), next);
            assert!(!save(dir.path(), "a.txt", "stale", &doc.version, false).unwrap().saved);
        }
    }
    #[test]
    fn deletion_and_invalid_paths() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!save(dir.path(), "a.txt", "hello", "missing", false).unwrap().saved);
        assert!(save(dir.path(), "a.txt", "hello", "missing", true).unwrap().saved);
        for path in ["../a", ".git/config", "/outside", "a.txt:stream"] { assert!(read(dir.path(), path).is_err()); }
        assert!(read(dir.path(), ".").is_err());
        std::fs::write(dir.path().join("binary"), [0, 1]).unwrap();
        assert!(read(dir.path(), "binary").unwrap().read_only_reason.is_some());
    }
    #[test]
    fn saves_worktree_without_staging_and_rejects_read_only_files() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "original\r\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap(); index.write().unwrap();
        let staged = index.get_path(Path::new("a.txt"), 0).unwrap().id;
        let before = read(dir.path(), "a.txt").unwrap();
        assert!(save(dir.path(), "a.txt", "changed\r\n", &before.version, false).unwrap().saved);
        assert_eq!(repo.index().unwrap().get_path(Path::new("a.txt"), 0).unwrap().id, staged);
        let permissions = path.metadata().unwrap().permissions();
        let mut locked = permissions.clone(); locked.set_readonly(true); std::fs::set_permissions(&path, locked).unwrap();
        let locked = read(dir.path(), "a.txt").unwrap();
        assert!(locked.read_only_reason.is_some());
        assert!(save(dir.path(), "a.txt", "denied", &locked.version, false).is_err());
        std::fs::set_permissions(&path, permissions).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "changed\r\n");
    }
    #[test]
    fn rejects_oversized_non_utf8_directories_and_symbolic_links() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().join("a.txt");
        std::fs::write(&at, [0xff, 0xfe, 0x80]).unwrap();
        assert!(read(dir.path(), "a.txt").unwrap().content.is_none());
        std::fs::write(&at, vec![b'a'; LIMIT + 1]).unwrap();
        assert!(read(dir.path(), "a.txt").unwrap().read_only_reason.unwrap().contains("5 MiB"));
        assert!(save(dir.path(), "a.txt", &"a".repeat(LIMIT + 1), "oversized", false).is_err());
        std::fs::create_dir(dir.path().join("folder")).unwrap();
        assert!(read(dir.path(), "folder").is_err());
        #[cfg(unix)]
        { std::os::unix::fs::symlink(&at, dir.path().join("link")).unwrap(); assert!(read(dir.path(), "link").is_err()); }
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&at, dir.path().join("link")).is_ok() { assert!(read(dir.path(), "link").is_err()); }
    }
    #[test]
    fn save_as_creates_without_clobbering_and_overwrites_only_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("notes")).unwrap();
        let first = save_as(dir.path(), "notes/new.txt", "第一版\n", false).unwrap();
        assert!(first.saved);
        assert_eq!(first.conflict, None);
        assert_eq!(first.document.path, "notes/new.txt");
        assert_eq!(first.document.content.as_deref(), Some("第一版\n"));
        assert!(first.document.exists);
        assert_eq!(first.document.version, git2::Oid::hash_object(git2::ObjectType::Blob, "第一版\n".as_bytes()).unwrap().to_string());
        assert_eq!(std::fs::read_to_string(dir.path().join("notes/new.txt")).unwrap(), "第一版\n");

        std::fs::write(dir.path().join("notes/new.txt"), "外部修改\n").unwrap();
        let blocked = save_as(dir.path(), "notes/new.txt", "第二版\n", false).unwrap();
        assert!(!blocked.saved);
        assert_eq!(blocked.conflict, Some(SaveAsConflict::Exists));
        assert_eq!(blocked.document.content.as_deref(), Some("外部修改\n"));
        assert_eq!(std::fs::read_to_string(dir.path().join("notes/new.txt")).unwrap(), "外部修改\n");

        let replaced = save_as(dir.path(), "notes/new.txt", "第二版\n", true).unwrap();
        assert!(replaced.saved);
        assert_eq!(replaced.conflict, None);
        assert_eq!(std::fs::read_to_string(dir.path().join("notes/new.txt")).unwrap(), "第二版\n");
        assert_eq!(replaced.document.version, git2::Oid::hash_object(git2::ObjectType::Blob, "第二版\n".as_bytes()).unwrap().to_string());

        // 覆盖模式不会创建原本不存在的目标；目标若在检查期间出现，仍会作为 Exists 冲突返回。
        let created = save_as(dir.path(), "fresh.txt", "new", true).unwrap();
        assert!(created.saved);
        assert_eq!(std::fs::read_to_string(dir.path().join("fresh.txt")).unwrap(), "new");
    }
    #[test]
    fn save_as_rejects_invalid_targets_and_unsafe_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("folder")).unwrap();
        std::fs::write(dir.path().join("binary.bin"), [0xff, 0xfe, 0x80]).unwrap();
        for path in ["../escape.txt", "folder/../../escape.txt", ".git/config", "/outside.txt", "C:/outside.txt", "a:b.txt", "folder", "missing/new.txt", ".", "", "folder/"] {
            assert!(save_as(dir.path(), path, "text", false).is_err(), "path should be rejected: {path}");
        }
        assert!(!dir.path().join("..").join("escape.txt").exists());
        let blocked = save_as(dir.path(), "binary.bin", "text", false).unwrap();
        assert!(!blocked.saved);
        assert_eq!(blocked.conflict, Some(SaveAsConflict::Exists));
        assert!(blocked.document.read_only_reason.is_some());
        assert!(save_as(dir.path(), "binary.bin", "text", true).is_err());
        assert_eq!(std::fs::read(dir.path().join("binary.bin")).unwrap(), [0xff, 0xfe, 0x80]);
        assert!(save_as(dir.path(), "new.txt", &"a".repeat(LIMIT + 1), false).is_err());
        assert!(save_as(dir.path(), "new.txt", "a\0b", false).is_err());
        assert!(!dir.path().join("new.txt").exists());
        // 只读目标在显式覆盖时仍被拒绝，且内容保持不变。
        let readonly = dir.path().join("locked.txt");
        std::fs::write(&readonly, "owner").unwrap();
        let mut permissions = readonly.metadata().unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&readonly, permissions).unwrap();
        assert!(save_as(dir.path(), "locked.txt", "changed", true).is_err());
        assert_eq!(std::fs::read_to_string(&readonly).unwrap(), "owner");
        let mut permissions = readonly.metadata().unwrap().permissions();
        permissions.set_readonly(false);
        std::fs::set_permissions(&readonly, permissions).unwrap();
    }
}
