//! 工作区文件操作：新建、重命名、复制、移动、删除、外部导入。
//!
//! 设计要点：
//! - 所有写操作都先经 [`resolve`] 归一化为工作区内的绝对路径，拒绝 `..`、绝对路径、
//!   `.git` 内部、含 `:` 的 Windows 数据流路径以及任意层级的符号链接。
//! - 批量操作逐条独立执行，单个条目失败不影响其它条目，最终以报告形式返回。
//! - 删除默认进入系统回收站（可撤销），也支持不可恢复的永久删除。

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// 一次导入最多处理的顶层条目数（拖放/粘贴的防护上限）。
pub const MAX_IMPORT_ENTRIES: usize = 100;
/// 递归复制时的条目数上限，超过即报错而非静默截断。
pub const MAX_IMPORT_TOTAL_ENTRIES: usize = 50_000;
/// 单个文件大小上限（2 GiB）。
pub const MAX_IMPORT_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// 目标同名时的处理策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    /// 自动改名（`a.txt` → `a (1).txt`）。
    Rename,
    /// 覆盖已存在的目标。
    Overwrite,
    /// 跳过已存在的目标。
    Skip,
}

/// 导入/移动方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferMode {
    Copy,
    Move,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ImportAction {
    Copied,
    Moved,
    Skipped,
    Overwritten,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportItem {
    pub source: String,
    pub target_path: String,
    pub action: ImportAction,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ImportReport {
    pub items: Vec<ImportItem>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeleteFailure {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DeleteReport {
    pub deleted: Vec<String>,
    pub failed: Vec<DeleteFailure>,
}

// ---------------------------------------------------------------------------
// 路径解析与校验
// ---------------------------------------------------------------------------

fn is_git_component(part: &str) -> bool {
    // Windows 会忽略结尾的点和空格，`\.git ` / `.git.` 实际仍指向 `.git`。
    part.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".git")
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::InvalidPath(message.into())
}

/// 校验单个路径片段（新建文件名、重命名新名）是否可作为文件/目录名。
pub fn validate_name(name: &str) -> AppResult<()> {
    // 不做 trim：Windows 同样禁止结尾的空格，只有真正的空串才是"空名称"。
    if name.trim().is_empty() {
        return Err(invalid("名称不能为空"));
    }
    let trimmed = name;
    if trimmed == "." || trimmed == ".." {
        return Err(invalid("名称不能是 . 或 .."));
    }
    if trimmed.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err(invalid(r#"名称不能包含下列字符: \ / : * ? " < > |"#));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(invalid("名称不能包含控制字符"));
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err(invalid("名称不能以空格或点结尾"));
    }
    let stem = trimmed.split('.').next().unwrap_or(trimmed);
    const RESERVED: [&str; 22] = [
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
        "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        return Err(invalid(format!("“{trimmed}”是系统保留名称")));
    }
    if is_git_component(trimmed) {
        return Err(invalid("不允许操作 .git"));
    }
    Ok(())
}

/// 把工作区相对路径解析为绝对路径，并做完整的越界与符号链接校验。
///
/// `allow_missing` 为真时允许最后一段尚不存在（用于新建）。
pub fn resolve(workdir: &Path, rel: &str) -> AppResult<PathBuf> {
    let normalized = rel.replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Err(invalid("路径不能为空"));
    }
    let rel_path = Path::new(trimmed);
    if rel_path.is_absolute() {
        return Err(invalid("不能使用绝对路径"));
    }
    if trimmed.contains(':') {
        return Err(invalid("路径不能包含冒号"));
    }
    for component in rel_path.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_string_lossy();
                if is_git_component(&part) {
                    return Err(invalid("不允许访问 .git 内部"));
                }
            }
            Component::CurDir => {}
            _ => return Err(invalid("路径不能包含上级目录引用")),
        }
    }

    let root = workdir.canonicalize()?;
    let mut at = root.clone();
    for component in rel_path.components() {
        let Component::Normal(part) = component else { continue };
        at.push(part);
        match std::fs::symlink_metadata(&at) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(invalid("不支持操作符号链接"));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(error.into()),
        }
    }
    let parent = at.parent().ok_or_else(|| invalid("路径无效"))?;
    // 父目录必须存在且仍在工作区内（新建/重命名到不存在的目录一律拒绝）。
    let parent = parent.canonicalize()?;
    if !parent.starts_with(&root) {
        return Err(invalid("目标位于工作区之外"));
    }
    Ok(at)
}

fn display_path(workdir: &Path, path: &Path) -> String {
    // `resolve` 会 canonicalize，Windows 上得到的可能是 `//?/C:/…`，
    // 因此要先用规范化后的工作区根比对。
    let root = workdir.canonicalize().unwrap_or_else(|_| workdir.to_path_buf());
    if let Ok(rel) = path.strip_prefix(&root) {
        return rel.to_string_lossy().replace('\\', "/");
    }
    match git2::Repository::discover(workdir)
        .ok()
        .and_then(|repo| repo.workdir().map(Path::to_path_buf))
        .and_then(|dir| dir.canonicalize().ok())
        .and_then(|dir| path.strip_prefix(dir).ok().map(Path::to_path_buf))
    {
        Some(rel) => rel.to_string_lossy().replace('\\', "/"),
        None => path.to_string_lossy().replace('\\', "/"),
    }
}

fn join_rel(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{}/{}", parent.trim_end_matches('/'), name)
    }
}

impl ImportReport {
    fn push_ok(&mut self, source: &str, target: &str, action: ImportAction) {
        self.items.push(ImportItem {
            source: source.to_string(),
            target_path: target.to_string(),
            action,
        });
    }
    fn push_err(&mut self, source: &str, error: impl std::fmt::Display) {
        self.errors.push(format!("{source}: {error}"));
    }
}

// ---------------------------------------------------------------------------
// 新建 / 重命名
// ---------------------------------------------------------------------------

/// 新建空文件；同名已存在时报错，不覆盖既有内容。
pub fn create_file(workdir: &Path, rel: &str) -> AppResult<String> {
    ensure_parent_exists(workdir, rel)?;
    let target = resolve(workdir, rel)?;
    if target.exists() {
        return Err(invalid("同名文件或文件夹已存在"));
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)?;
    Ok(display_path(workdir, &target))
}

/// 新建文件夹（只创建一级，父目录必须存在）。
pub fn create_dir(workdir: &Path, rel: &str) -> AppResult<String> {
    ensure_parent_exists(workdir, rel)?;
    let target = resolve(workdir, rel)?;
    if target.exists() {
        return Err(invalid("同名文件或文件夹已存在"));
    }
    std::fs::create_dir(&target)?;
    Ok(display_path(workdir, &target))
}

/// 新建只创建一级条目，父目录必须已经存在（不做隐式 `mkdir -p`）。
fn ensure_parent_exists(workdir: &Path, rel: &str) -> AppResult<()> {
    let parent_rel = match rel.replace('\\', "/").rfind('/') {
        Some(index) => rel.replace('\\', "/")[..index].to_string(),
        None => return Ok(()),
    };
    if parent_rel.is_empty() {
        return Ok(());
    }
    let parent = resolve(workdir, &parent_rel)?;
    if !parent.is_dir() {
        return Err(invalid("父目录不存在"));
    }
    Ok(())
}

/// 在同一目录内重命名。
pub fn rename_entry(workdir: &Path, rel: &str, new_name: &str) -> AppResult<String> {
    validate_name(new_name)?;
    let name = new_name;
    let source = resolve(workdir, rel)?;
    if std::fs::symlink_metadata(&source).is_err() {
        return Err(invalid("要重命名的条目不存在"));
    }
    let parent = source.parent().ok_or_else(|| invalid("路径无效"))?;
    let target = parent.join(name);
    if let Some(parent_rel) = Path::new(rel).parent() {
        let parent_rel = parent_rel.to_string_lossy().replace('\\', "/");
        // 复用完整校验，确保新名字段不会逃逸。
        let _ = resolve(workdir, &join_rel(&parent_rel, name))?;
    } else {
        let _ = resolve(workdir, name)?;
    }
    if target.exists() {
        if target == source {
            return Ok(display_path(workdir, &source));
        }
        return Err(invalid("同名文件或文件夹已存在"));
    }
    std::fs::rename(&source, &target)?;
    Ok(display_path(workdir, &target))
}

// ---------------------------------------------------------------------------
// 复制 / 移动 / 导入
// ---------------------------------------------------------------------------

fn unique_target(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    };
    for index in 1..10_000 {
        let next = dir.join(format!("{stem} ({index}){ext}"));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem} (copy){ext}"))
}

fn copy_dir_recursive(source: &Path, target: &Path, budget: &mut usize) -> AppResult<()> {
    let entries = std::fs::read_dir(source)?;
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        if is_git_component(&name.to_string_lossy()) {
            continue;
        }
        let meta = std::fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            continue;
        }
        *budget = budget.checked_sub(1).ok_or_else(|| {
            invalid(format!(
                "导入条目超过上限（{MAX_IMPORT_TOTAL_ENTRIES}），请分批导入"
            ))
        })?;
        let next = target.join(&name);
        if meta.is_dir() {
            std::fs::create_dir_all(&next)?;
            copy_dir_recursive(&path, &next, budget)?;
        } else {
            if meta.len() > MAX_IMPORT_FILE_BYTES {
                return Err(invalid(format!(
                    "文件超过单文件上限（{} GiB）：{}",
                    MAX_IMPORT_FILE_BYTES / 1024 / 1024 / 1024,
                    path.to_string_lossy()
                )));
            }
            std::fs::copy(&path, &next)?;
        }
    }
    Ok(())
}

fn remove_path(path: &Path) -> AppResult<()> {
    let meta = std::fs::symlink_metadata(path)?;
    if meta.is_dir() {
        std::fs::remove_dir_all(path)?;
    } else {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

fn move_path(source: &Path, target: &Path) -> AppResult<()> {
    match std::fs::rename(source, target) {
        Ok(()) => Ok(()),
        Err(error) if error.raw_os_error() == Some(18) => {
            // EXDEV：跨卷移动退化为复制后删除。
            let meta = std::fs::symlink_metadata(source)?;
            if meta.is_dir() {
                std::fs::create_dir_all(target)?;
                let mut budget = MAX_IMPORT_TOTAL_ENTRIES;
                copy_dir_recursive(source, target, &mut budget)?;
            } else {
                std::fs::copy(source, target)?;
            }
            remove_path(source)
        }
        Err(error) => Err(error.into()),
    }
}

/// 解析来源条目：绝对路径直接使用外部文件，`rel:` 前缀表示工作区内相对路径。
fn classify_source(workdir: &Path, source: &str) -> AppResult<(PathBuf, bool)> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err(invalid("来源路径为空"));
    }
    if let Some(relative) = trimmed.strip_prefix("rel:") {
        let at = resolve(workdir, relative)?;
        if std::fs::symlink_metadata(&at).is_err() {
            return Err(invalid("要操作的条目不存在"));
        }
        return Ok((at, true));
    }
    let raw = trimmed.strip_prefix("abs:").unwrap_or(trimmed);
    let path = Path::new(raw);
    if !path.is_absolute() {
        let at = resolve(workdir, raw)?;
        if std::fs::symlink_metadata(&at).is_err() {
            return Err(invalid("要操作的条目不存在"));
        }
        return Ok((at, true));
    }
    let meta = std::fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Err(invalid("不支持导入符号链接"));
    }
    // 外部路径必须先经拖放/对话框显式授权，否则任何绝对路径都能被读入工作区。
    let canonical = path.canonicalize()?;
    let key = compare_key(&canonical);
    let allowed = external_grants()
        .lock()
        .map(|grants| {
            // 授权的是拖入的顶层条目；其内部文件通过比较键前缀继承授权。
            grants.contains(&key)
                || grants.iter().any(|grant| {
                    key.starts_with(grant.as_str())
                        && key.as_bytes().get(grant.len()) == Some(&b'/')
                })
        })
        .unwrap_or(false);
    if !allowed {
        return Err(invalid("未授权的外部路径，请通过拖放或对话框重新选择"));
    }
    Ok((canonical, false))
}

/// 把若干条目复制或移动到工作区的目标目录。
///
/// `sources` 的每一项可以是外部绝对路径（会复制，绝不删除源）或 `rel:xxx`
/// 形式的工作区相对路径；`move` 模式下工作区内条目会被移动到目标目录。
pub fn transfer(
    workdir: &Path,
    sources: &[String],
    dest_dir: &str,
    mode: TransferMode,
    policy: ConflictPolicy,
) -> AppResult<ImportReport> {
    if sources.is_empty() {
        return Ok(ImportReport::default());
    }
    if sources.len() > MAX_IMPORT_ENTRIES {
        return Err(invalid(format!(
            "一次最多处理 {MAX_IMPORT_ENTRIES} 项，请分批导入"
        )));
    }
    let root = workdir.canonicalize()?;
    let dest = if dest_dir.trim().is_empty() {
        root.clone()
    } else {
        let at = resolve(workdir, dest_dir)?;
        if !at.is_dir() {
            return Err(invalid("目标不是文件夹"));
        }
        at
    };

    let mut report = ImportReport::default();
    let mut seen: HashSet<PathBuf> = HashSet::new();

    for source in sources {
        let outcome: AppResult<()> = (|| {
            let (from, inside) = classify_source(workdir, source)?;
            if !seen.insert(from.clone()) {
                return Ok(());
            }
            if inside && from == root {
                return Err(invalid("不能移动或复制工作区根目录"));
            }
            let name = from
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .ok_or_else(|| invalid("来源路径没有文件名"))?;
            if is_git_component(&name) {
                return Err(invalid("不允许操作 .git"));
            }
            // 不允许把目录移动到它自己或它的子目录里。
            if inside && dest.starts_with(&from) {
                return Err(invalid("不能移动到自身或子目录"));
            }
            let mut overwritten = false;
            let target = match (inside, from.parent() == Some(dest.as_path())) {
                // 同目录原地"复制"按 VS Code 规则生成重名副本；原地移动无意义。
                (true, true) => match mode {
                    TransferMode::Move => {
                        report.push_ok(source, &display_path(&root, &from), ImportAction::Skipped);
                        return Ok(());
                    }
                    TransferMode::Copy => unique_target(&dest, &name),
                },
                _ => {
                    let candidate = dest.join(&name);
                    if candidate.exists() {
                        match policy {
                            ConflictPolicy::Rename => unique_target(&dest, &name),
                            ConflictPolicy::Overwrite => {
                                remove_path(&candidate)?;
                                overwritten = true;
                                candidate
                            }
                            ConflictPolicy::Skip => {
                                report.push_ok(source, &display_path(&root, &candidate), ImportAction::Skipped);
                                return Ok(());
                            }
                        }
                    } else {
                        candidate
                    }
                }
            };
            match mode {
                TransferMode::Move if inside => move_path(&from, &target)?,
                _ => {
                    if from.is_dir() {
                        std::fs::create_dir_all(&target)?;
                        let mut budget = MAX_IMPORT_TOTAL_ENTRIES;
                        copy_dir_recursive(&from, &target, &mut budget)?;
                    } else {
                        let meta = std::fs::metadata(&from)?;
                        if meta.len() > MAX_IMPORT_FILE_BYTES {
                            return Err(invalid("文件超过单文件上限"));
                        }
                        std::fs::copy(&from, &target)?;
                    }
                }
            }
            let action = match (mode, inside, overwritten) {
                (TransferMode::Move, true, _) => ImportAction::Moved,
                (_, _, true) => ImportAction::Overwritten,
                _ => ImportAction::Copied,
            };
            report.push_ok(source, &display_path(&root, &target), action);
            Ok(())
        })();
        if let Err(error) = outcome {
            report.push_err(source, error);
        }
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// 删除
// ---------------------------------------------------------------------------

/// 删除若干工作区条目。`permanent` 为假时移入系统回收站。
pub fn delete_entries(workdir: &Path, rels: &[String], permanent: bool) -> AppResult<DeleteReport> {
    if rels.is_empty() {
        return Ok(DeleteReport::default());
    }
    let root = workdir.canonicalize()?;
    let mut report = DeleteReport::default();
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut targets: Vec<(String, PathBuf)> = Vec::new();

    for rel in rels {
        match resolve(workdir, rel) {
            Ok(path) => {
                if path == root {
                    report.failed.push(DeleteFailure {
                        path: rel.clone(),
                        error: "不能删除工作区根目录".into(),
                    });
                    continue;
                }
                if seen.insert(path.clone()) {
                    targets.push((rel.clone(), path));
                }
            }
            Err(error) => report.failed.push(DeleteFailure {
                path: rel.clone(),
                error: error.to_string(),
            }),
        }
    }
    // 先删除更深的路径，避免父目录被删除后子条目报"不存在"。
    targets.sort_by_key(|(_, path)| std::cmp::Reverse(path.components().count()));

    for (rel, path) in targets {
        if std::fs::symlink_metadata(&path).is_err() {
            report.failed.push(DeleteFailure {
                path: rel,
                error: "条目不存在（可能已被删除）".into(),
            });
            continue;
        }
        let result = if permanent {
            remove_path(&path)
        } else {
            trash::delete(&path).map_err(|error| AppError::State(format!("无法移入回收站：{error}")))
        };
        match result {
            Ok(()) => report.deleted.push(display_path(&root, &path)),
            Err(error) => {
                let error = if !permanent {
                    // 回收站不可用时退化为提示用户改用永久删除，绝不静默删除。
                    format!("{error}（可改用永久删除）")
                } else {
                    error.to_string()
                };
                report.failed.push(DeleteFailure { path: rel, error });
            }
        }
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// 外部路径读取授权
// ---------------------------------------------------------------------------

/// 用户显式选择过（拖放/对话框）的外部路径；只允许读取，用于复制进工作区。
/// 键统一为 [`compare_key`]，因此 `\\?\C:\x`、`C:\x` 与大小写差异都视为同一路径。
fn external_grants() -> &'static Mutex<HashSet<String>> {
    static GRANTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    GRANTS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 授权一批外部路径；返回逐条失败原因。
pub fn grant_external(paths: &[String]) -> Vec<String> {
    let Ok(mut grants) = external_grants().lock() else {
        return vec!["授权表不可用".to_string()];
    };
    let mut errors = Vec::new();
    for path in paths {
        let trimmed = path.trim();
        let candidate = Path::new(trimmed);
        // 只接受绝对、真实存在且非符号链接的路径，避免把任意字符串塞进授权表。
        if trimmed.is_empty() || !candidate.is_absolute() {
            errors.push(format!("{trimmed}: 只支持绝对路径"));
            continue;
        }
        match std::fs::symlink_metadata(candidate) {
            Ok(meta) if meta.file_type().is_symlink() => {
                errors.push(format!("{trimmed}: 不支持符号链接"))
            }
            Ok(_) => match candidate.canonicalize() {
                Ok(real) => {
                    grants.insert(compare_key(&real));
                    grants.insert(compare_key(candidate));
                }
                Err(error) => errors.push(format!("{trimmed}: {error}")),
            },
            Err(error) => errors.push(format!("{trimmed}: {error}")),
        }
    }
    errors
}

/// 收回授权。
pub fn revoke_external(paths: &[String]) {
    let Ok(mut grants) = external_grants().lock() else {
        return;
    };
    for path in paths {
        let candidate = Path::new(path.trim());
        grants.remove(&compare_key(candidate));
        if let Ok(real) = candidate.canonicalize() {
            grants.remove(&compare_key(&real));
        }
    }
}

/// 路径在比较前统一成"无 `\\?\` 前缀 + 正斜杠 + 小写（Windows）"的形式。
fn compare_key(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    let text = text.strip_prefix("//?/").unwrap_or(&text).to_string();
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    }
}

#[cfg(test)]
pub fn external_grant_count() -> usize {
    external_grants().lock().map(|grants| grants.len()).unwrap_or(0)
}

/// 移动（内部拖放/剪切粘贴）的便捷封装。
pub fn move_entries(
    workdir: &Path,
    sources: &[String],
    dest_dir: &str,
    policy: ConflictPolicy,
) -> AppResult<ImportReport> {
    transfer(workdir, sources, dest_dir, TransferMode::Move, policy)
}

/// 复制（内部复制粘贴/拖放）的便捷封装。
pub fn copy_entries(
    workdir: &Path,
    sources: &[String],
    dest_dir: &str,
    policy: ConflictPolicy,
) -> AppResult<ImportReport> {
    transfer(workdir, sources, dest_dir, TransferMode::Copy, policy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(dir.path().join("README.md"), "# hi\n").unwrap();
        dir
    }

    #[test]
    fn creates_files_and_dirs_without_overwriting() {
        let dir = setup();
        let root = dir.path();
        assert_eq!(create_file(root, "src/new.ts").unwrap(), "src/new.ts");
        assert!(root.join("src/new.ts").exists());
        let error = create_file(root, "src/new.ts").unwrap_err().to_string();
        assert!(error.contains("已存在"), "{error}");
        assert_eq!(create_dir(root, "src/deep").unwrap(), "src/deep");
        assert!(root.join("src/deep").is_dir());
        assert!(create_dir(root, "missing/child").is_err());
        assert!(create_file(root, "missing/a.txt").is_err());
    }

    #[test]
    fn renames_and_rejects_invalid_names() {
        let dir = setup();
        let root = dir.path();
        assert_eq!(
            rename_entry(root, "README.md", "READ.md").unwrap(),
            "READ.md"
        );
        assert!(root.join("READ.md").exists());
        assert!(!root.join("README.md").exists());
        assert!(rename_entry(root, "READ.md", "src/main.rs").is_err());
        for name in ["", "..", "a/b", "a\\b", "con", "bad*name", "trail."] {
            assert!(rename_entry(root, "READ.md", name).is_err(), "{name}");
        }
        assert!(rename_entry(root, "nope.txt", "x.txt").is_err());
    }

    #[test]
    fn copies_directories_and_generates_unique_names() {
        let dir = setup();
        let root = dir.path();
        let report = copy_entries(root, &["rel:src".into()], "", ConflictPolicy::Rename).unwrap();
        assert_eq!(report.errors.len(), 0, "{:?}", report.errors);
        assert!(root.join("src (1)/main.rs").exists());
        assert!(root.join("src/main.rs").exists());

        let same = copy_entries(root, &["rel:README.md".into()], "", ConflictPolicy::Rename).unwrap();
        assert_eq!(same.items[0].target_path, "README (1).md");
        assert!(root.join("README (1).md").exists());
    }

    #[test]
    fn moves_within_workspace_and_skips_self_targets() {
        let dir = setup();
        let root = dir.path();
        let report = move_entries(root, &["rel:README.md".into()], "src", ConflictPolicy::Rename).unwrap();
        assert_eq!(report.items[0].action, ImportAction::Moved);
        assert!(root.join("src/README.md").exists());
        assert!(!root.join("README.md").exists());

        let noop = move_entries(root, &["rel:src/README.md".into()], "src", ConflictPolicy::Rename).unwrap();
        assert_eq!(noop.items[0].action, ImportAction::Skipped);

        // 目标是文件而非目录 → 整体拒绝。
        let nested = move_entries(root, &["rel:src".into()], "src/main.rs", ConflictPolicy::Rename);
        assert!(nested.is_err());
        // 把目录移进它自己 → 逐条失败，但整体请求成功返回。
        let into_self = move_entries(root, &["rel:src".into()], "src", ConflictPolicy::Rename).unwrap();
        assert_eq!(into_self.items.len(), 0);
        assert_eq!(into_self.errors.len(), 1);
        assert!(into_self.errors[0].contains("自身或子目录"));
    }

    #[test]
    fn imports_external_files_and_folders() {
        let dir = setup();
        let root = dir.path();
        let outside = tempfile::tempdir().unwrap();
        // 外部路径必须先授权，否则不允许读入工作区。
        let granted = grant_external(&[outside.path().to_string_lossy().to_string()]);
        assert!(granted.is_empty(), "{granted:?}");
        let before = external_grant_count();
        assert!(before >= 1);
        let nested = outside.path().join("pkg");
        std::fs::create_dir_all(nested.join("inner")).unwrap();
        std::fs::write(nested.join("inner/a.txt"), "a").unwrap();
        std::fs::write(outside.path().join("note.txt"), "note").unwrap();
        // .git 目录必须被跳过。
        std::fs::create_dir_all(nested.join(".git")).unwrap();
        std::fs::write(nested.join(".git/config"), "x").unwrap();

        let report = transfer(
            root,
            &[
                nested.to_string_lossy().to_string(),
                outside.path().join("note.txt").to_string_lossy().to_string(),
            ],
            "src",
            TransferMode::Copy,
            ConflictPolicy::Rename,
        )
        .unwrap();
        assert_eq!(report.errors.len(), 0, "{:?}", report.errors);
        assert!(root.join("src/pkg/inner/a.txt").exists());
        assert!(!root.join("src/pkg/.git").exists());
        assert_eq!(std::fs::read_to_string(root.join("src/note.txt")).unwrap(), "note");
        // 复制不删除源。
        assert!(nested.join("inner/a.txt").exists());

        // 未授权的外部文件被拒绝。
        let other = tempfile::tempdir().unwrap();
        let stray = other.path().join("stray.txt");
        std::fs::write(&stray, "x").unwrap();
        let denied = transfer(
            root,
            &[stray.to_string_lossy().to_string()],
            "",
            TransferMode::Copy,
            ConflictPolicy::Rename,
        )
        .unwrap();
        assert_eq!(denied.items.len(), 0);
        assert!(denied.errors[0].contains("未授权"), "{:?}", denied.errors);

        // 收回授权后同一个来源不再可用。
        revoke_external(&[outside.path().to_string_lossy().to_string()]);
        assert_eq!(external_grant_count(), before - 1);
    }

    #[test]
    fn reports_partial_failures_without_aborting() {
        let dir = setup();
        let root = dir.path();
        let report = copy_entries(
            root,
            &["rel:README.md".into(), "rel:missing.txt".into()],
            "src",
            ConflictPolicy::Rename,
        )
        .unwrap();
        assert_eq!(report.items.len(), 1);
        assert_eq!(report.errors.len(), 1);
    }

    #[test]
    fn rejects_traversal_absolute_git_and_symlinks() {
        let dir = setup();
        let root = dir.path();
        for rel in ["../outside.txt", "/etc/passwd", ".git/config", "src/../README.md", "a:b"] {
            assert!(resolve(root, rel).is_err(), "{rel}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("README.md"), root.join("link.md")).unwrap();
            assert!(resolve(root, "link.md").is_err());
        }
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(root.join("README.md"), root.join("link.md")).is_ok() {
            assert!(resolve(root, "link.md").is_err());
            let report = copy_entries(root, &["rel:link.md".into()], "src", ConflictPolicy::Rename).unwrap();
            assert_eq!(report.errors.len(), 1);
        }
    }

    #[test]
    fn permanent_delete_removes_entries_and_reports_failures() {
        let dir = setup();
        let root = dir.path();
        let report = delete_entries(root, &["README.md".into(), "src".into(), "missing".into()], true).unwrap();
        assert!(report.deleted.contains(&"README.md".to_string()));
        assert!(report.deleted.contains(&"src".to_string()));
        assert!(!root.join("README.md").exists());
        assert!(!root.join("src").exists());
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].path, "missing");
        // 工作区根永远不可删除。
        let root_delete = delete_entries(root, &["".into()], true).unwrap();
        assert_eq!(root_delete.failed.len(), 1);
    }

    #[test]
    fn name_validation_matches_windows_rules() {
        assert!(validate_name("ok.txt").is_ok());
        assert!(validate_name("中文 名称.md").is_ok());
        assert!(validate_name(".gitignore").is_ok());
        assert!(validate_name("").is_err());
        assert!(validate_name(".git").is_err());
        assert!(validate_name(".GIT").is_err());
        assert!(validate_name(".git ").is_err());
        assert!(validate_name("nul.txt").is_err());
        assert!(validate_name("end ").is_err());
    }
}
