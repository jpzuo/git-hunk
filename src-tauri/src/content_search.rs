//! 工作区全局文件内容搜索引擎（对标 VS Code Search / ripgrep 语义）。
//!
//! 特性：
//! - 使用 `ignore::WalkBuilder` 高速遍历工作区，原生支持 `.gitignore` 与包含/排除 glob 过滤
//! - 使用 `regex::Regex`（线性时间执行，无回溯 ReDoS 风险）支持区分大小写、全词匹配与正则模式
//! - 自动跳过 `.git`、常见构建/依赖缓存、二进制文件
//! - 对超长压缩单行按命中分组裁剪，并统一换算为 JS UTF-16 代码单元偏移

use std::fs::File;
use std::io::{BufRead, BufReader, Cursor, Read};
use std::path::Path;

use ignore::overrides::{Override, OverrideBuilder};
use ignore::{WalkBuilder, WalkState};
use regex::{Regex, RegexBuilder};

#[cfg(test)]
use crate::commands::{is_image_extension, is_markdown_extension};
use crate::error::{AppError, AppResult};

const BINARY_SNIFF_BYTES: usize = 8192;

#[derive(Debug, Clone, serde::Deserialize)]
pub struct ContentSearchOptions {
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub use_regex: bool,
    #[serde(default)]
    pub include_pattern: Option<String>,
    #[serde(default)]
    pub exclude_pattern: Option<String>,
    #[serde(default = "default_true")]
    pub use_ignore_files: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct MatchRange {
    /// 命中起始位置（UTF-16 代码单元偏移，可直接供前端 `String.slice` 使用）
    pub start: usize,
    /// 命中结束位置（UTF-16 代码单元偏移，可直接供前端 `String.slice` 使用）
    pub end: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct LineContentMatch {
    /// 1-based 行号
    pub line_number: usize,
    /// 1-based 首个命中点的 UTF-16 列号（基于原始未裁剪行）
    pub column: usize,
    /// 供侧栏树展示的行文本片段（超长行或深度缩进行会做安全裁剪）
    pub line_text: String,
    pub truncated_left: bool,
    pub truncated_right: bool,
    /// `line_text` 内命中的所有片段区间（UTF-16 偏移）
    pub ranges: Vec<MatchRange>,
}

#[cfg(test)]
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FileContentMatch {
    pub path: String,
    pub name: String,
    pub is_markdown: bool,
    pub is_image: bool,
    pub match_count: usize,
    pub matches: Vec<LineContentMatch>,
}

#[cfg(test)]
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ContentSearchResult {
    pub files: Vec<FileContentMatch>,
    pub total_files: usize,
    pub total_matches: usize,
    pub searched_files: usize,
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn build_search_regex(opts: &ContentSearchOptions) -> AppResult<Regex> {
    let raw = opts.query.as_str();
    let base = if opts.use_regex {
        raw.to_string()
    } else {
        regex::escape(raw)
    };

    let pattern = if opts.whole_word {
        if opts.use_regex {
            format!(r"\b(?:{base})\b")
        } else {
            let prefix = if raw.chars().next().is_some_and(is_word_char) {
                r"\b"
            } else {
                ""
            };
            let suffix = if raw.chars().last().is_some_and(is_word_char) {
                r"\b"
            } else {
                ""
            };
            format!("{prefix}{base}{suffix}")
        }
    } else {
        base
    };

    RegexBuilder::new(&pattern)
        .case_insensitive(!opts.case_sensitive)
        .build()
        .map_err(|e| AppError::State(format!("正则表达式无效: {e}")))
}

fn push_expanded_glob(
    builder: &mut OverrideBuilder,
    raw_token: &str,
    as_exclude: bool,
) -> AppResult<()> {
    let cleaned = raw_token.trim().replace('\\', "/");
    let cleaned = cleaned.trim_start_matches("./").trim_matches('/');
    if cleaned.is_empty() {
        return Ok(());
    }

    let has_glob_meta = cleaned.contains('*')
        || cleaned.contains('?')
        || cleaned.contains('[')
        || cleaned.contains('{');
    let prefix = if as_exclude { "!" } else { "" };

    builder
        .add(&format!("{prefix}{cleaned}"))
        .map_err(|e| AppError::State(format!("路径过滤表达式无效 ({raw_token}): {e}")))?;

    if !has_glob_meta {
        builder
            .add(&format!("{prefix}{cleaned}/**"))
            .map_err(|e| AppError::State(format!("路径过滤表达式无效 ({raw_token}): {e}")))?;
    }

    Ok(())
}

fn build_filter_overrides(
    workdir: &Path,
    include_pattern: Option<&str>,
    exclude_pattern: Option<&str>,
) -> AppResult<(Option<Override>, Option<Override>)> {
    let mut inc_builder = OverrideBuilder::new(workdir);
    let mut exc_builder = OverrideBuilder::new(workdir);
    let mut has_include = false;
    let mut has_exclude = false;

    if let Some(raw_inc) = include_pattern {
        for part in raw_inc.split(',') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(neg) = trimmed.strip_prefix('!') {
                push_expanded_glob(&mut exc_builder, neg, true)?;
                has_exclude = true;
            } else {
                push_expanded_glob(&mut inc_builder, trimmed, false)?;
                has_include = true;
            }
        }
    }

    if let Some(raw_exc) = exclude_pattern {
        for part in raw_exc.split(',') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let pat = trimmed.strip_prefix('!').unwrap_or(trimmed);
            push_expanded_glob(&mut exc_builder, pat, true)?;
            has_exclude = true;
        }
    }

    let include_ov = if has_include {
        Some(
            inc_builder
                .build()
                .map_err(|e| AppError::State(format!("包含规则构建失败: {e}")))?,
        )
    } else {
        None
    };

    let exclude_ov = if has_exclude {
        Some(
            exc_builder
                .build()
                .map_err(|e| AppError::State(format!("排除规则构建失败: {e}")))?,
        )
    } else {
        None
    };

    Ok((include_ov, exclude_ov))
}

fn is_known_binary_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "bmp"
            | "avif"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "eot"
            | "mp3"
            | "mp4"
            | "webm"
            | "ogg"
            | "wav"
            | "flac"
            | "avi"
            | "mov"
            | "zip"
            | "tar"
            | "gz"
            | "bz2"
            | "xz"
            | "7z"
            | "rar"
            | "pdf"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "exe"
            | "dll"
            | "so"
            | "dylib"
            | "lib"
            | "a"
            | "pdb"
            | "obj"
            | "wasm"
            | "node"
            | "class"
            | "jar"
            | "pyc"
            | "pyo"
    )
}

fn should_skip_default_dir(
    path: &Path,
    name: &str,
    use_ignore_files: bool,
    skip_build_dirs: bool,
) -> bool {
    if name == ".git" {
        return true;
    }
    if !use_ignore_files {
        return false;
    }
    if matches!(
        name,
        "node_modules" | ".pnpm-store" | "__pycache__" | ".venv" | ".next" | ".nuxt" | ".turbo"
    ) {
        return true;
    }
    if skip_build_dirs
        && matches!(
            name,
            ".vite"
                | ".cache"
                | ".eslintcache"
                | ".parcel-cache"
                | "dist"
                | "build"
                | "target"
                | "out"
                | "coverage"
        )
    {
        return true;
    }
    path.join("CACHEDIR.TAG").exists()
}

fn clip_matched_line(
    line: &str,
    raw_byte_ranges: &[(usize, usize)],
    column: usize,
    leading_ws: usize,
) -> Option<LineContentMatch> {
    let first = *raw_byte_ranges.first()?;
    let content_start = if first.0 < leading_ws { 0 } else { leading_ws };
    let near_start = line[content_start..first.0].chars().take(61).count() <= 60;
    let window_start = if near_start {
        content_start
    } else {
        line[..first.0]
            .char_indices()
            .rev()
            .nth(47)
            .map(|(offset, _)| offset)
            .unwrap_or(content_start)
            .max(content_start)
    };
    let window_end = line[first.0..]
        .char_indices()
        .nth(172)
        .map(|(offset, _)| first.0 + offset)
        .unwrap_or(line.len());
    let truncated_left = window_start > content_start;
    let truncated_right = window_end < line.len();
    let core = &line[window_start..window_end];
    let prefix = if truncated_left { "…" } else { "" };
    let suffix = if truncated_right { "…" } else { "" };
    let prefix_utf16 = if truncated_left { 1usize } else { 0usize };

    let mut ranges = Vec::with_capacity(raw_byte_ranges.len());
    for &(b_start, b_end) in raw_byte_ranges {
        if b_end <= window_start || b_start >= window_end {
            continue;
        }
        let rel_s = b_start.max(window_start) - window_start;
        let rel_e = b_end.min(window_end) - window_start;
        let start = prefix_utf16 + core[..rel_s].encode_utf16().count();
        let end = prefix_utf16 + core[..rel_e].encode_utf16().count();
        if end > start {
            ranges.push(MatchRange { start, end });
        }
    }

    if ranges.is_empty() {
        return None;
    }

    Some(LineContentMatch {
        line_number: 0,
        column,
        line_text: format!("{prefix}{core}{suffix}"),
        truncated_left,
        truncated_right,
        ranges,
    })
}

/// Scan a file without a result count or byte-size limit. A line is the regex unit.
fn search_single_file<F, C>(
    path: &Path,
    regex: &Regex,
    cancelled: &C,
    mut emit: F,
) -> std::io::Result<Option<&'static str>>
where
    F: FnMut(LineContentMatch, usize) -> std::io::Result<()>,
    C: Fn() -> bool + Sync,
{
    let mut file = File::open(path)?;
    let mut sniff = [0u8; BINARY_SNIFF_BYTES];
    let n = file.read(&mut sniff)?;
    if sniff[..n].contains(&0) {
        return Ok(Some("binary"));
    }
    let prefix = Cursor::new(&sniff[..n]);
    let mut reader = BufReader::new(prefix.chain(file));
    let mut bytes = Vec::new();
    let mut line_number = 0;
    while !cancelled() {
        bytes.clear();
        if reader.read_until(b'\n', &mut bytes)? == 0 {
            break;
        }
        line_number += 1;
        if bytes.contains(&0) {
            return Ok(Some("binary"));
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            return Ok(Some("encoding"));
        };
        let line = text.trim_end_matches(['\n', '\r']);
        let leading_ws = line.len() - line.trim_start_matches([' ', '\t']).len();
        let mut column_byte = 0;
        let mut column_utf16 = 1;
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        let mut flush = |ranges: &mut Vec<(usize, usize)>| -> std::io::Result<()> {
            if let Some(&(first, _)) = ranges.first() {
                column_utf16 += line[column_byte..first].encode_utf16().count();
                column_byte = first;
            }
            if let Some(mut snippet) = clip_matched_line(line, ranges, column_utf16, leading_ws) {
                snippet.line_number = line_number;
                emit(snippet, ranges.len())?;
            }
            ranges.clear();
            Ok(())
        };
        for m in regex.find_iter(line) {
            if cancelled() {
                return Ok(None);
            }
            if m.start() == m.end() {
                continue;
            }
            if !ranges.is_empty() && (ranges.len() == 64 || m.start() - ranges[0].0 > 160) {
                flush(&mut ranges)?;
            }
            ranges.push((m.start(), m.end()));
        }
        flush(&mut ranges)?;
    }
    Ok(None)
}

pub enum ScanMessage {
    Batch {
        path: String,
        records: Vec<LineContentMatch>,
        hits: usize,
    },
    FileDone,
    Skipped {
        kind: String,
        path: String,
        reason: String,
    },
}

pub fn validate_options(opts: &ContentSearchOptions) -> AppResult<()> {
    build_search_regex(opts)?;
    // Validate globs before starting the background task.
    build_filter_overrides(
        Path::new("."),
        opts.include_pattern.as_deref(),
        opts.exclude_pattern.as_deref(),
    )?;
    Ok(())
}

/// Sink applies bounded backpressure; cancellation is independent of result delivery.
pub fn scan<C, S>(
    workdir: &Path,
    opts: &ContentSearchOptions,
    cancelled: C,
    sink: S,
) -> AppResult<()>
where
    C: Fn() -> bool + Sync,
    S: Fn(ScanMessage) -> bool + Sync,
{
    if opts.query.is_empty() || (!opts.use_regex && opts.query.trim().is_empty()) {
        return Ok(());
    }
    let regex = build_search_regex(opts)?;
    let (include_ov, exclude_ov) = build_filter_overrides(
        workdir,
        opts.include_pattern.as_deref(),
        opts.exclude_pattern.as_deref(),
    )?;
    let use_ignore = opts.use_ignore_files;
    let skip_build_dirs = use_ignore && include_ov.is_none();
    let skip_binary_ext = use_ignore && include_ov.is_none();
    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 6))
        .unwrap_or(4);
    let mut builder = WalkBuilder::new(workdir);
    builder
        .hidden(false)
        .follow_links(false)
        .git_ignore(use_ignore)
        .git_exclude(use_ignore)
        .git_global(false)
        .parents(use_ignore)
        .ignore(use_ignore)
        .threads(worker_count);
    let root = workdir.to_path_buf();
    builder.filter_entry(move |entry| {
        let is_dir = entry.file_type().is_some_and(|ft| ft.is_dir());
        let name = entry.file_name().to_string_lossy();
        if entry.depth() > 0 && name == ".git" {
            return false;
        }
        if entry.depth() > 0
            && is_dir
            && should_skip_default_dir(entry.path(), &name, use_ignore, skip_build_dirs)
        {
            return false;
        }
        if entry.depth() > 0 {
            if let Some(ref ex) = exclude_ov {
                if let Ok(rel) = entry.path().strip_prefix(&root) {
                    if ex.matched(rel, is_dir).is_ignore() {
                        return false;
                    }
                }
            }
        }
        true
    });
    builder.build_parallel().run(|| {
        let (regex, include_ov, cancelled, sink) = (&regex, &include_ov, &cancelled, &sink);
        Box::new(move |entry| {
            if cancelled() {
                return WalkState::Quit;
            }
            let dent = match entry {
                Ok(dent) => dent,
                Err(error) => {
                    sink(ScanMessage::Skipped {
                        kind: "error".into(),
                        path: String::new(),
                        reason: error.to_string(),
                    });
                    return WalkState::Continue;
                }
            };
            if !dent.file_type().is_some_and(|ft| ft.is_file()) {
                return WalkState::Continue;
            }
            let rel = dent
                .path()
                .strip_prefix(workdir)
                .expect("walker stays inside root");
            if include_ov
                .as_ref()
                .is_some_and(|inc| !inc.matched(rel, false).is_whitelist())
            {
                return WalkState::Continue;
            }
            let path = rel.to_string_lossy().replace('\\', "/");
            let ext = dent
                .path()
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if skip_binary_ext && is_known_binary_extension(ext) {
                sink(ScanMessage::Skipped {
                    kind: "binary".into(),
                    path,
                    reason: "binary extension".into(),
                });
                return WalkState::Continue;
            }
            let mut batch = Vec::new();
            let mut batch_bytes = 0;
            let mut hits = 0;
            let send_batch = |batch: &mut Vec<LineContentMatch>, hits: &mut usize| {
                if batch.is_empty() {
                    return true;
                }
                sink(ScanMessage::Batch {
                    path: path.clone(),
                    records: std::mem::take(batch),
                    hits: std::mem::take(hits),
                })
            };
            let result = search_single_file(dent.path(), regex, cancelled, |record, count| {
                batch_bytes += record.line_text.len() + record.ranges.len() * 16;
                batch.push(record);
                hits += count;
                if batch.len() >= 64 || batch_bytes >= 65536 {
                    batch_bytes = 0;
                    if !send_batch(&mut batch, &mut hits) {
                        return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
                    }
                }
                Ok(())
            });
            send_batch(&mut batch, &mut hits);
            match result {
                Ok(Some(kind)) => {
                    sink(ScanMessage::Skipped {
                        kind: kind.into(),
                        path,
                        reason: kind.into(),
                    });
                }
                Err(error) if !cancelled() => {
                    sink(ScanMessage::Skipped {
                        kind: "error".into(),
                        path,
                        reason: error.to_string(),
                    });
                }
                _ => {}
            }
            sink(ScanMessage::FileDone);
            if cancelled() {
                WalkState::Quit
            } else {
                WalkState::Continue
            }
        })
    });
    Ok(())
}

/// Test adapter for existing matching/filtering assertions; production uses disk-backed sessions.
#[cfg(test)]
pub fn search_content_internal(
    workdir: &Path,
    opts: &ContentSearchOptions,
) -> AppResult<ContentSearchResult> {
    let files =
        std::sync::Mutex::new(std::collections::BTreeMap::<String, FileContentMatch>::new());
    let searched = std::sync::atomic::AtomicUsize::new(0);
    scan(
        workdir,
        opts,
        || false,
        |msg| {
            match msg {
                ScanMessage::Batch {
                    path,
                    records,
                    hits,
                } => {
                    let mut files = files.lock().unwrap();
                    let name = Path::new(&path)
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned();
                    let ext = Path::new(&name)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("");
                    let file = files
                        .entry(path.clone())
                        .or_insert_with(|| FileContentMatch {
                            path,
                            name: name.clone(),
                            is_markdown: is_markdown_extension(ext),
                            is_image: is_image_extension(ext),
                            match_count: 0,
                            matches: vec![],
                        });
                    file.matches.extend(records);
                    file.match_count += hits;
                }
                ScanMessage::Skipped { kind, path, .. }
                    if matches!(kind.as_str(), "binary" | "encoding") =>
                {
                    files.lock().unwrap().remove(&path);
                }
                ScanMessage::FileDone => {
                    searched.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
                _ => {}
            }
            true
        },
    )?;
    let files: Vec<_> = files.into_inner().unwrap().into_values().collect();
    Ok(ContentSearchResult {
        total_files: files.len(),
        total_matches: files.iter().map(|f| f.match_count).sum(),
        searched_files: searched.load(std::sync::atomic::Ordering::Relaxed),
        files,
    })
}
