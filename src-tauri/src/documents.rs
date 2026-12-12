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
}
