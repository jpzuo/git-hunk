//! 工作区内的 JavaScript/TypeScript 导入路径解析。
//!
//! 解析只读取 `tsconfig.json` / `jsconfig.json` 及其本地相对 `extends` 链，
//! 不执行配置、不解析 `node_modules` 包，也不读取目标源文件正文。所有目标
//! 候选都要经过工作区包含性、`.git` / `node_modules` 与符号链接校验。

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

const SOURCE_EXTENSIONS: &[&str] = &["ts", "tsx", "js", "jsx", "mjs", "cjs"];
const CANDIDATE_EXTENSIONS: &[&str] = &["ts", "tsx", "js", "jsx", "mjs", "cjs", "json"];
const CONFIG_FILES: &[&str] = &["tsconfig.json", "jsconfig.json"];
const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_CONFIG_DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ImportResolution {
    Resolved { path: String },
    External,
    Unresolved { reason: UnresolvedReason },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnresolvedReason {
    NotFound,
    OutsideWorkspace,
    Blocked,
}

/// 解析工作区内的一个静态导入路径。
///
/// `importer` 必须是工作区相对路径，且扩展名为受支持的 JS/TS 源码扩展名。
/// 目标缺失或不允许访问都通过 [`ImportResolution`] 返回；只有工作区无法访问、
/// importer 非法等调用错误才返回 `Err`。
pub fn resolve(workspace: &Path, importer: &str, specifier: &str) -> AppResult<ImportResolution> {
    let root = workspace.canonicalize()?;
    let importer = Importer::validate(&root, importer)?;
    Ok(resolve_specifier(&root, &importer, specifier))
}

fn resolve_specifier(root: &Path, importer: &Importer, specifier: &str) -> ImportResolution {
    if specifier.contains('\0') {
        return unresolved(UnresolvedReason::Blocked);
    }

    let without_suffix = strip_query_fragment(specifier);
    if without_suffix.is_empty() {
        return unresolved(UnresolvedReason::NotFound);
    }

    let normalized = without_suffix.replace('\\', "/");
    if is_absolute_like(&normalized) {
        return unresolved(UnresolvedReason::OutsideWorkspace);
    }
    if has_url_scheme(&normalized) {
        return ImportResolution::External;
    }

    if is_relative_specifier(&normalized) {
        let Some(base_dir) = importer.path.parent() else {
            return unresolved(UnresolvedReason::NotFound);
        };
        let stem = match normalize_against_base(root, base_dir, &normalized) {
            Ok(stem) => stem,
            Err(reason) => return unresolved(reason),
        };
        return probe_module(root, &stem);
    }

    let Some(config) = nearest_config(root, &importer.path) else {
        return ImportResolution::External;
    };
    resolve_non_relative(root, &normalized, &config)
}

fn unresolved(reason: UnresolvedReason) -> ImportResolution {
    ImportResolution::Unresolved { reason }
}

fn resolved_at(root: &Path, real: &Path) -> ImportResolution {
    let path = real
        .strip_prefix(root)
        .unwrap_or(real)
        .to_string_lossy()
        .replace('\\', "/");
    ImportResolution::Resolved { path }
}

fn strip_query_fragment(specifier: &str) -> &str {
    let mut end = specifier.len();
    if let Some(index) = specifier.find('?') {
        end = end.min(index);
    }
    if let Some(index) = specifier.find('#') {
        end = end.min(index);
    }
    &specifier[..end]
}

fn is_relative_specifier(specifier: &str) -> bool {
    matches!(specifier, "." | "..") || specifier.starts_with("./") || specifier.starts_with("../")
}

/// 判断已经将反斜杠统一为 `/` 的路径是否绝对、盘符路径或 UNC 路径。
fn is_absolute_like(value: &str) -> bool {
    let bytes = value.as_bytes();
    value.starts_with('/')
        || value.starts_with('\\')
        || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
}

fn has_url_scheme(value: &str) -> bool {
    let Some(colon) = value.find(':') else {
        return false;
    };
    let bytes = value.as_bytes();
    let scheme = &bytes[..colon];
    if scheme.is_empty() || !scheme[0].is_ascii_alphabetic() {
        return false;
    }
    // 单字母加冒号是 Windows 盘符，不是 URL scheme（盘符已在前面处理）。
    if scheme.len() == 1 {
        return false;
    }
    scheme
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

fn is_blocked_component(name: &str) -> bool {
    name.eq_ignore_ascii_case(".git") || name.eq_ignore_ascii_case("node_modules")
}

fn relative_has_blocked(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    relative.components().any(|component| match component {
        Component::Normal(part) => part.to_str().is_some_and(is_blocked_component),
        _ => false,
    })
}

struct Importer {
    path: PathBuf,
}

impl Importer {
    fn validate(root: &Path, importer: &str) -> AppResult<Self> {
        let invalid = |message: String| AppError::InvalidPath(message);
        if importer.is_empty() {
            return Err(invalid("importer 不能为空".into()));
        }
        if importer.contains('\0') {
            return Err(invalid("importer 包含非法字符".into()));
        }

        let normalized = importer.replace('\\', "/");
        if is_absolute_like(&normalized) {
            return Err(invalid("importer 必须是工作区相对路径".into()));
        }

        let mut parts: Vec<OsString> = Vec::new();
        for component in Path::new(&normalized).components() {
            match component {
                Component::CurDir => {}
                Component::Normal(part) => {
                    let text = part.to_string_lossy();
                    if text.contains(':') || is_blocked_component(&text) {
                        return Err(invalid(format!("importer 路径不可访问: {importer}")));
                    }
                    parts.push(part.to_os_string());
                }
                Component::ParentDir => {
                    return Err(invalid("importer 不能包含上级目录引用".into()));
                }
                Component::RootDir | Component::Prefix(_) => {
                    return Err(invalid("importer 必须是工作区相对路径".into()));
                }
            }
        }

        let Some(last) = parts.last() else {
            return Err(invalid("importer 不能为空".into()));
        };
        let extension = Path::new(last)
            .extension()
            .and_then(OsStr::to_str)
            .map(str::to_ascii_lowercase);
        if !extension
            .as_deref()
            .is_some_and(|ext| SOURCE_EXTENSIONS.contains(&ext))
        {
            return Err(invalid(format!(
                "importer 不是受支持的 JS/TS 源码文件: {importer}"
            )));
        }

        let mut lexical = root.to_path_buf();
        for part in &parts {
            lexical.push(part);
        }

        // 文件存在时以真实路径为准，阻止 importer 自身通过符号链接逃逸。
        // 不要求 importer 必须已落盘：未保存/刚删除的文档仍可用于解析跳转。
        match fs::canonicalize(&lexical) {
            Ok(real) => {
                if !real.starts_with(root) {
                    return Err(invalid("importer 位于工作区之外".into()));
                }
                if relative_has_blocked(root, &real) {
                    return Err(invalid("importer 位于受保护目录".into()));
                }
                let metadata = fs::metadata(&real)?;
                if !metadata.is_file() {
                    return Err(invalid("importer 必须是普通文件".into()));
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }

        // 以文档在工作区中的路径（而非符号链接的真实位置）查找最近的 tsconfig；
        // 真实路径只用于上面的越界/受保护目录校验。
        Ok(Self { path: lexical })
    }
}

/// 在 `base`（绝对路径）上拼接并词法归一化 `addition`，同时校验包含性与受保护目录。
///
/// 这里只做词法归一化，不访问文件系统；后续候选探测还会 canonicalize 并再次验证。
fn normalize_against_base(
    root: &Path,
    base: &Path,
    addition: &str,
) -> Result<PathBuf, UnresolvedReason> {
    if addition.contains('\0') {
        return Err(UnresolvedReason::Blocked);
    }
    let normalized = addition.replace('\\', "/");
    if is_absolute_like(&normalized) {
        return Err(UnresolvedReason::OutsideWorkspace);
    }

    let relative_base = base
        .strip_prefix(root)
        .map_err(|_| UnresolvedReason::OutsideWorkspace)?;
    let mut parts: Vec<OsString> = Vec::new();
    for component in relative_base.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => {
                let text = part.to_string_lossy();
                if text.contains(':') || is_blocked_component(&text) {
                    return Err(UnresolvedReason::Blocked);
                }
                parts.push(part.to_os_string());
            }
            Component::ParentDir => {
                if parts.pop().is_none() {
                    return Err(UnresolvedReason::OutsideWorkspace);
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(UnresolvedReason::OutsideWorkspace);
            }
        }
    }

    for component in Path::new(&normalized).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => {
                let text = part.to_string_lossy();
                if text.contains(':') || is_blocked_component(&text) {
                    return Err(UnresolvedReason::Blocked);
                }
                parts.push(part.to_os_string());
            }
            Component::ParentDir => {
                if parts.pop().is_none() {
                    return Err(UnresolvedReason::OutsideWorkspace);
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(UnresolvedReason::OutsideWorkspace);
            }
        }
    }

    let mut target = root.to_path_buf();
    for part in parts {
        target.push(part);
    }
    Ok(target)
}

fn probe_error_reason(error: &std::io::Error) -> UnresolvedReason {
    if error.kind() == ErrorKind::NotFound {
        UnresolvedReason::NotFound
    } else {
        UnresolvedReason::Blocked
    }
}

fn probe_file(root: &Path, candidate: &Path) -> Result<PathBuf, UnresolvedReason> {
    if !candidate.starts_with(root) {
        return Err(UnresolvedReason::OutsideWorkspace);
    }
    if relative_has_blocked(root, candidate) {
        return Err(UnresolvedReason::Blocked);
    }
    let metadata = fs::metadata(candidate).map_err(|error| probe_error_reason(&error))?;
    if metadata.is_dir() {
        return Err(UnresolvedReason::NotFound);
    }
    if !metadata.is_file() {
        return Err(UnresolvedReason::Blocked);
    }
    let real = fs::canonicalize(candidate).map_err(|error| probe_error_reason(&error))?;
    if !real.starts_with(root) {
        return Err(UnresolvedReason::OutsideWorkspace);
    }
    if relative_has_blocked(root, &real) {
        return Err(UnresolvedReason::Blocked);
    }
    Ok(real)
}

fn probe_directory(root: &Path, candidate: &Path) -> Result<Option<PathBuf>, UnresolvedReason> {
    if !candidate.starts_with(root) {
        return Err(UnresolvedReason::OutsideWorkspace);
    }
    if relative_has_blocked(root, candidate) {
        return Err(UnresolvedReason::Blocked);
    }
    let metadata = match fs::metadata(candidate) {
        Ok(metadata) => metadata,
        Err(error) => {
            return match probe_error_reason(&error) {
                UnresolvedReason::NotFound => Ok(None),
                reason => Err(reason),
            };
        }
    };
    if !metadata.is_dir() {
        return Ok(None);
    }
    let real = fs::canonicalize(candidate).map_err(|error| probe_error_reason(&error))?;
    if !real.starts_with(root) {
        return Err(UnresolvedReason::OutsideWorkspace);
    }
    if relative_has_blocked(root, &real) {
        return Err(UnresolvedReason::Blocked);
    }
    Ok(Some(real))
}

fn try_file(root: &Path, candidate: &Path) -> Result<Option<PathBuf>, UnresolvedReason> {
    match probe_file(root, candidate) {
        Ok(real) => Ok(Some(real)),
        Err(UnresolvedReason::NotFound) => Ok(None),
        Err(reason) => Err(reason),
    }
}

fn extension_lower(path: &Path) -> Option<String> {
    path.extension()
        .and_then(OsStr::to_str)
        .map(str::to_ascii_lowercase)
}

fn append_extension(path: &Path, extension: &str) -> PathBuf {
    let mut raw = path.as_os_str().to_os_string();
    raw.push(".");
    raw.push(extension);
    PathBuf::from(raw)
}

/// 显式 JS 扩展名缺失时的 TS 源码替换顺序；精确文件与目录 index 由调用方另行处理。
fn replacement_extensions(extension: &str) -> &'static [&'static str] {
    match extension {
        "js" => &["ts", "tsx", "jsx"],
        "jsx" => &["tsx", "ts"],
        "mjs" => &["ts", "tsx"],
        "cjs" => &["ts", "tsx"],
        "ts" => &["tsx"],
        "tsx" => &["ts"],
        _ => &[],
    }
}

fn probe_module(root: &Path, stem: &Path) -> ImportResolution {
    // 1. 精确文件优先（包括目录同名但实际是目录的情况，目录不会直接返回）。
    match try_file(root, stem) {
        Ok(Some(real)) => return resolved_at(root, &real),
        Ok(None) => {}
        Err(reason) => return unresolved(reason),
    }

    // 2. 显式 JS 扩展名替换，或 3. 无扩展名候选。
    match extension_lower(stem).filter(|extension| !extension.is_empty()) {
        Some(extension) if SOURCE_EXTENSIONS.contains(&extension.as_str()) => {
            for replacement in replacement_extensions(&extension) {
                let candidate = stem.with_extension(replacement);
                match try_file(root, &candidate) {
                    Ok(Some(real)) => return resolved_at(root, &real),
                    Ok(None) => {}
                    Err(reason) => return unresolved(reason),
                }
            }
        }
        None => {
            for extension in CANDIDATE_EXTENSIONS {
                let candidate = append_extension(stem, extension);
                match try_file(root, &candidate) {
                    Ok(Some(real)) => return resolved_at(root, &real),
                    Ok(None) => {}
                    Err(reason) => return unresolved(reason),
                }
            }
        }
        Some(_) => {}
    }

    // 4. 目录 index（始终返回实际文件，绝不把目录本身作为结果）。
    match probe_directory(root, stem) {
        Ok(Some(directory)) => {
            for extension in CANDIDATE_EXTENSIONS {
                let candidate = directory.join(format!("index.{extension}"));
                match try_file(root, &candidate) {
                    Ok(Some(real)) => return resolved_at(root, &real),
                    Ok(None) => {}
                    Err(reason) => return unresolved(reason),
                }
            }
        }
        Ok(None) => {}
        Err(reason) => return unresolved(reason),
    }

    unresolved(UnresolvedReason::NotFound)
}

#[derive(Debug, Clone, Default)]
struct EffectiveConfig {
    base_url: Option<PathBuf>,
    paths: Option<Vec<PathMapping>>,
}

#[derive(Debug, Clone)]
struct PathMapping {
    pattern: String,
    targets: Vec<PathTarget>,
}

#[derive(Debug, Clone)]
struct PathTarget {
    base: PathBuf,
    template: String,
}

fn join_config_path(config_dir: &Path, raw: &str) -> PathBuf {
    let normalized = raw.replace('\\', "/");
    if normalized.is_empty() {
        return config_dir.to_path_buf();
    }
    let path = Path::new(&normalized);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        config_dir.join(path)
    }
}

fn nearest_config(root: &Path, importer_path: &Path) -> Option<EffectiveConfig> {
    let mut directory = importer_path.parent()?;
    if !directory.starts_with(root) {
        return None;
    }

    loop {
        for name in CONFIG_FILES {
            let candidate = directory.join(name);
            if let Some(config) = load_config_file(root, &candidate, &mut Vec::new()) {
                return Some(config);
            }
        }
        if directory == root {
            break;
        }
        let parent = directory.parent()?;
        if parent == directory || !parent.starts_with(root) {
            break;
        }
        directory = parent;
    }
    None
}

fn load_config_file(
    root: &Path,
    candidate: &Path,
    stack: &mut Vec<PathBuf>,
) -> Option<EffectiveConfig> {
    if stack.len() >= MAX_CONFIG_DEPTH {
        return None;
    }

    let real = fs::canonicalize(candidate).ok()?;
    if !real.starts_with(root) || relative_has_blocked(root, &real) {
        return None;
    }
    let metadata = fs::metadata(&real).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CONFIG_BYTES {
        return None;
    }
    if stack.iter().any(|active| active == &real) {
        return None;
    }

    stack.push(real.clone());
    let result = (|| -> Option<EffectiveConfig> {
        let text = fs::read_to_string(&real).ok()?;
        let value = parse_jsonc(&text)?;
        let object = value.as_object()?;
        let config_dir = real.parent()?;

        let mut effective = EffectiveConfig::default();
        let mut extended = Vec::new();
        match object.get("extends") {
            Some(Value::String(value)) => extended.push(value.as_str()),
            Some(Value::Array(values)) => {
                extended.extend(values.iter().filter_map(Value::as_str));
            }
            _ => {}
        }
        for entry in extended {
            if let Some(base) = load_extends(root, config_dir, entry, stack) {
                if base.base_url.is_some() {
                    effective.base_url = base.base_url;
                }
                if base.paths.is_some() {
                    effective.paths = base.paths;
                }
            }
        }

        let Some(options) = object.get("compilerOptions").and_then(Value::as_object) else {
            return Some(effective);
        };

        let own_base_url = options
            .get("baseUrl")
            .and_then(Value::as_str)
            .map(|raw| join_config_path(config_dir, raw));
        if own_base_url.is_some() {
            effective.base_url = own_base_url.clone();
        }

        if let Some(paths) = options.get("paths").and_then(Value::as_object) {
            // 与 TypeScript 一致：声明 paths 会整体替换继承来的 paths。
            // 无自身 baseUrl 时，paths 目标相对当前配置文件目录解析。
            let path_base = own_base_url.as_deref().unwrap_or(config_dir);
            let mut mappings = Vec::new();
            for (pattern, raw_targets) in paths {
                let Some(raw_targets) = raw_targets.as_array() else {
                    continue;
                };
                let targets = raw_targets
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|target| PathTarget {
                        base: path_base.to_path_buf(),
                        template: target.replace('\\', "/"),
                    })
                    .collect();
                mappings.push(PathMapping {
                    pattern: pattern.clone(),
                    targets,
                });
            }
            effective.paths = Some(mappings);
        }

        Some(effective)
    })();
    stack.pop();
    result
}

fn load_extends(
    root: &Path,
    config_dir: &Path,
    raw: &str,
    stack: &mut Vec<PathBuf>,
) -> Option<EffectiveConfig> {
    let normalized = raw.replace('\\', "/");
    if !is_relative_specifier(&normalized) {
        // 包名 extends 需要读 node_modules，不在解析范围内。
        return None;
    }
    let resolved = normalize_against_base(root, config_dir, &normalized).ok()?;
    let mut candidates = vec![resolved.clone()];
    if !normalized.ends_with(".json") {
        let mut json_path = resolved.as_os_str().to_os_string();
        json_path.push(".json");
        candidates.push(PathBuf::from(json_path));
    }
    candidates.push(resolved.join("tsconfig.json"));

    for candidate in candidates {
        if let Some(config) = load_config_file(root, &candidate, stack) {
            return Some(config);
        }
    }
    None
}

fn expand_path_target(template: &str, capture: &str) -> String {
    template.replace('*', capture)
}

fn select_path_mapping<'a>(
    mappings: &'a [PathMapping],
    specifier: &str,
) -> Option<(&'a PathMapping, String)> {
    let mut best: Option<(&PathMapping, String, usize, usize)> = None;
    for mapping in mappings {
        if mapping.pattern == specifier {
            return Some((mapping, String::new()));
        }
        let Some(star) = mapping.pattern.find('*') else {
            continue;
        };
        if mapping.pattern[star + 1..].contains('*') {
            continue;
        }
        let prefix = &mapping.pattern[..star];
        let suffix = &mapping.pattern[star + 1..];
        if specifier.len() < prefix.len() + suffix.len()
            || !specifier.starts_with(prefix)
            || !specifier.ends_with(suffix)
        {
            continue;
        }
        let capture = &specifier[prefix.len()..specifier.len() - suffix.len()];
        let score = (prefix.len(), suffix.len());
        if best
            .as_ref()
            .is_none_or(|(_, _, best_prefix, best_suffix)| score > (*best_prefix, *best_suffix))
        {
            best = Some((mapping, capture.to_string(), score.0, score.1));
        }
    }
    best.map(|(mapping, capture, _, _)| (mapping, capture))
}

fn failure_priority(reasons: &[UnresolvedReason]) -> UnresolvedReason {
    if reasons.contains(&UnresolvedReason::Blocked) {
        UnresolvedReason::Blocked
    } else if reasons.contains(&UnresolvedReason::OutsideWorkspace) {
        UnresolvedReason::OutsideWorkspace
    } else {
        UnresolvedReason::NotFound
    }
}

fn resolve_non_relative(
    root: &Path,
    specifier: &str,
    config: &EffectiveConfig,
) -> ImportResolution {
    if let Some(mappings) = config.paths.as_deref() {
        if let Some((mapping, capture)) = select_path_mapping(mappings, specifier) {
            let mut failures = Vec::new();
            for target in &mapping.targets {
                let expanded = expand_path_target(&target.template, &capture);
                let stem = match normalize_against_base(root, &target.base, &expanded) {
                    Ok(stem) => stem,
                    Err(reason) => {
                        failures.push(reason);
                        continue;
                    }
                };
                match probe_module(root, &stem) {
                    resolution @ ImportResolution::Resolved { .. } => return resolution,
                    ImportResolution::Unresolved { reason } => failures.push(reason),
                    ImportResolution::External => {}
                }
            }
            return unresolved(failure_priority(&failures));
        }
    }

    if let Some(base_url) = &config.base_url {
        let stem = match normalize_against_base(root, base_url, specifier) {
            Ok(stem) => stem,
            Err(reason) => return unresolved(reason),
        };
        return match probe_module(root, &stem) {
            ImportResolution::Unresolved {
                reason: UnresolvedReason::NotFound,
            } => ImportResolution::External,
            other => other,
        };
    }

    ImportResolution::External
}

/// 去掉 JSONC 注释与尾随逗号后解析 JSON；任何配置语法问题都回退为 `None`。
fn parse_jsonc(source: &str) -> Option<Value> {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    let bytes = source.as_bytes();
    let mut without_comments = Vec::with_capacity(bytes.len());
    let mut index = 0;
    let mut in_string = false;
    while index < bytes.len() {
        let byte = bytes[index];
        if in_string {
            without_comments.push(byte);
            if byte == b'\\' && index + 1 < bytes.len() {
                without_comments.push(bytes[index + 1]);
                index += 2;
                continue;
            }
            if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if byte == b'"' {
            in_string = true;
            without_comments.push(byte);
            index += 1;
        } else if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
            index += 2;
            while index < bytes.len() && bytes[index] != b'\n' && bytes[index] != b'\r' {
                index += 1;
            }
            without_comments.push(b' ');
        } else if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            index += 2;
            while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/') {
                index += 1;
            }
            if index + 1 < bytes.len() {
                index += 2;
            } else {
                index = bytes.len();
            }
            without_comments.push(b' ');
        } else {
            without_comments.push(byte);
            index += 1;
        }
    }

    let mut cleaned = Vec::with_capacity(without_comments.len());
    let mut index = 0;
    let mut in_string = false;
    while index < without_comments.len() {
        let byte = without_comments[index];
        if in_string {
            cleaned.push(byte);
            if byte == b'\\' && index + 1 < without_comments.len() {
                cleaned.push(without_comments[index + 1]);
                index += 2;
                continue;
            }
            if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if byte == b'"' {
            in_string = true;
            cleaned.push(byte);
            index += 1;
            continue;
        }
        if byte == b',' {
            let mut lookahead = index + 1;
            while lookahead < without_comments.len()
                && without_comments[lookahead].is_ascii_whitespace()
            {
                lookahead += 1;
            }
            if lookahead < without_comments.len()
                && matches!(without_comments[lookahead], b'}' | b']')
            {
                index += 1;
                continue;
            }
        }
        cleaned.push(byte);
        index += 1;
    }

    serde_json::from_slice(&cleaned).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn fixture() -> (TempDir, PathBuf) {
        let sandbox = tempfile::tempdir().expect("create temp directory");
        let root = sandbox.path().join("workspace");
        fs::create_dir_all(&root).unwrap();
        (sandbox, root)
    }

    fn write(root: &Path, relative: &str, contents: &str) {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn resolve_ok(root: &Path, importer: &str, specifier: &str) -> ImportResolution {
        resolve(root, importer, specifier).expect("resolution should not return an error")
    }

    fn assert_resolved(root: &Path, importer: &str, specifier: &str, expected: &str) {
        assert_eq!(
            resolve_ok(root, importer, specifier),
            ImportResolution::Resolved {
                path: expected.to_string()
            },
            "importer={importer:?}, specifier={specifier:?}"
        );
    }

    fn assert_unresolved(root: &Path, importer: &str, specifier: &str, expected: UnresolvedReason) {
        assert_eq!(
            resolve_ok(root, importer, specifier),
            ImportResolution::Unresolved { reason: expected },
            "importer={importer:?}, specifier={specifier:?}"
        );
    }

    fn assert_external(root: &Path, importer: &str, specifier: &str) {
        assert_eq!(
            resolve_ok(root, importer, specifier),
            ImportResolution::External,
            "importer={importer:?}, specifier={specifier:?}"
        );
    }

    #[cfg(unix)]
    fn make_file_link(original: &Path, link: &Path) -> bool {
        match std::os::unix::fs::symlink(original, link) {
            Ok(()) => true,
            Err(error) => {
                eprintln!("skipping symlink assertion: {error}");
                false
            }
        }
    }

    #[cfg(windows)]
    fn make_file_link(original: &Path, link: &Path) -> bool {
        match std::os::windows::fs::symlink_file(original, link) {
            Ok(()) => true,
            Err(error) => {
                eprintln!("skipping symlink assertion: {error}");
                false
            }
        }
    }

    #[cfg(not(any(unix, windows)))]
    fn make_file_link(_original: &Path, _link: &Path) -> bool {
        false
    }

    #[cfg(unix)]
    fn make_dir_link(original: &Path, link: &Path) -> bool {
        match std::os::unix::fs::symlink(original, link) {
            Ok(()) => true,
            Err(error) => {
                eprintln!("skipping symlink assertion: {error}");
                false
            }
        }
    }

    #[cfg(windows)]
    fn make_dir_link(original: &Path, link: &Path) -> bool {
        match std::os::windows::fs::symlink_dir(original, link) {
            Ok(()) => true,
            Err(error) => {
                eprintln!("skipping symlink assertion: {error}");
                false
            }
        }
    }

    #[cfg(not(any(unix, windows)))]
    fn make_dir_link(_original: &Path, _link: &Path) -> bool {
        false
    }

    #[test]
    fn serializes_the_import_resolution_contract() {
        assert_eq!(
            serde_json::to_value(ImportResolution::Resolved {
                path: "src/foo.ts".into()
            })
            .unwrap(),
            json!({"status": "resolved", "path": "src/foo.ts"})
        );
        assert_eq!(
            serde_json::to_value(ImportResolution::External).unwrap(),
            json!({"status": "external"})
        );
        for (reason, text) in [
            (UnresolvedReason::NotFound, "not_found"),
            (UnresolvedReason::OutsideWorkspace, "outside_workspace"),
            (UnresolvedReason::Blocked, "blocked"),
        ] {
            let value = serde_json::to_value(ImportResolution::Unresolved { reason }).unwrap();
            assert_eq!(value, json!({"status": "unresolved", "reason": text}));
            let decoded: ImportResolution = serde_json::from_value(value).unwrap();
            assert_eq!(decoded, ImportResolution::Unresolved { reason });
        }
    }

    #[test]
    fn resolves_relative_parent_and_nested_imports() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/util.ts", "");
        write(&root, "src/sub/deep.ts", "");
        write(&root, "src/features/card.tsx", "");
        write(&root, "shared/common.ts", "");

        assert_resolved(&root, "src/app.ts", "./util", "src/util.ts");
        assert_resolved(&root, "src/app.ts", "./util.ts", "src/util.ts");
        assert_resolved(&root, "src/sub/deep.ts", "../util", "src/util.ts");
        assert_resolved(&root, "src/app.ts", "../shared/common", "shared/common.ts");
        assert_resolved(&root, "src/app.ts", "./sub/deep.ts", "src/sub/deep.ts");
        assert_resolved(&root, "src/app.ts", "./sub/../util", "src/util.ts");
        assert_resolved(
            &root,
            "src/app.ts",
            "./features/card",
            "src/features/card.tsx",
        );
        assert_resolved(&root, "src/app.ts", "././features/../util", "src/util.ts");
    }

    #[test]
    fn prefers_exact_file_then_source_substitution_then_directory_index() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/exact.js", "");
        write(&root, "src/exact.ts", "");
        write(&root, "src/only-ts.ts", "");
        write(&root, "src/only-tsx.tsx", "");
        write(&root, "src/only-jsx.jsx", "");
        write(&root, "src/file-beats-index.ts", "");
        write(&root, "src/file-beats-index/index.ts", "");
        write(&root, "src/only-index/index.tsx", "");

        assert_resolved(&root, "src/app.ts", "./exact.js", "src/exact.js");
        assert_resolved(&root, "src/app.ts", "./only-ts.js", "src/only-ts.ts");
        assert_resolved(&root, "src/app.ts", "./only-tsx.js", "src/only-tsx.tsx");
        assert_resolved(&root, "src/app.ts", "./only-jsx.js", "src/only-jsx.jsx");
        assert_resolved(
            &root,
            "src/app.ts",
            "./file-beats-index",
            "src/file-beats-index.ts",
        );
        assert_resolved(
            &root,
            "src/app.ts",
            "./only-index",
            "src/only-index/index.tsx",
        );
    }

    #[test]
    fn probes_all_supported_candidate_extensions_and_json() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        for extension in CANDIDATE_EXTENSIONS {
            let name = format!("item-{extension}");
            let target = format!("src/{name}.{extension}");
            write(&root, &target, "");
            assert_resolved(&root, "src/app.ts", &format!("./{name}"), &target);
        }
        write(&root, "src/indexed/index.json", "");
        assert_resolved(&root, "src/app.ts", "./indexed", "src/indexed/index.json");
    }

    #[test]
    fn never_returns_a_directory_and_reports_missing_as_not_found() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/directory/child.ts", "");
        write(&root, "src/typed.ts/child.ts", "");

        assert_unresolved(
            &root,
            "src/app.ts",
            "./directory",
            UnresolvedReason::NotFound,
        );
        assert_unresolved(
            &root,
            "src/app.ts",
            "./directory/",
            UnresolvedReason::NotFound,
        );
        assert_unresolved(&root, "src/app.ts", "./missing", UnresolvedReason::NotFound);
        assert_unresolved(
            &root,
            "src/app.ts",
            "./typed.ts",
            UnresolvedReason::NotFound,
        );
    }

    #[test]
    fn strips_query_and_fragment_suffixes() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/query.ts", "");
        write(&root, "src/page.tsx", "");
        write(&root, "src/data.json", "");

        assert_resolved(&root, "src/app.ts", "./query?raw", "src/query.ts");
        assert_resolved(
            &root,
            "src/app.ts",
            "./query.ts?raw=1#fragment",
            "src/query.ts",
        );
        assert_resolved(&root, "src/app.ts", "./page?plain#L10", "src/page.tsx");
        assert_resolved(&root, "src/app.ts", "./data.json?raw", "src/data.json");
    }

    #[test]
    fn jsonc_parser_handles_comments_trailing_commas_bom_and_strings() {
        let source = r#"
        {
          // URL-like comment: https://example.com//not-a-comment
          "compilerOptions": {
            "baseUrl": "src", /* block
            comment */
            "paths": {
              "@/*": ["lib/*",],
            },
          },
        }
        "#;
        let with_bom = format!("\u{feff}{source}");
        let value = parse_jsonc(&with_bom).expect("JSONC should parse");
        assert_eq!(value["compilerOptions"]["baseUrl"], "src");
        assert_eq!(value["compilerOptions"]["paths"]["@/*"][0], "lib/*");

        let strings =
            parse_jsonc("{\"a\": \",}\", \"b\": \"escaped \\\" // not comment\",}").unwrap();
        assert_eq!(strings["a"], ",}");
        assert_eq!(strings["b"], "escaped \" // not comment");

        assert!(parse_jsonc("{").is_none());
        assert!(parse_jsonc("/* unterminated").is_none());
        assert!(parse_jsonc("{\"a\": 1,,}").is_none());
    }

    #[test]
    fn resolves_tsconfig_paths_base_url_and_multi_target_fallbacks() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/feature/index.ts", "");
        write(&root, "src/exact.ts", "");
        write(&root, "src/features/item.ts", "");
        write(&root, "src/base-only.ts", "");
        write(&root, "src/base-dir/index.ts", "");
        write(
            &root,
            "tsconfig.json",
            r#"{
              // A URL in a comment must not start a string: https://example.com//x
              "compilerOptions": {
                "baseUrl": ".", /* workspace root */
                "paths": {
                  "@/*": ["src/*",],
                  "@exact": ["src/exact.ts",],
                  "@multi/*": ["missing/*", "src/features/*",],
                },
              },
            }"#,
        );

        assert_resolved(&root, "src/app.ts", "@/feature", "src/feature/index.ts");
        assert_resolved(&root, "src/app.ts", "@exact", "src/exact.ts");
        assert_resolved(&root, "src/app.ts", "@multi/item", "src/features/item.ts");
        assert_resolved(&root, "src/app.ts", "@/feature?raw", "src/feature/index.ts");
        assert_unresolved(
            &root,
            "src/app.ts",
            "@/does-not-exist",
            UnresolvedReason::NotFound,
        );
        assert_resolved(&root, "src/app.ts", "src/base-only", "src/base-only.ts");
        assert_resolved(&root, "src/app.ts", "src/base-dir", "src/base-dir/index.ts");
        assert_external(&root, "src/app.ts", "react");
    }

    #[test]
    fn longest_matching_paths_pattern_wins_and_targets_keep_order() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/thing.ts", "");
        write(&root, "special/thing.ts", "");
        write(&root, "fallback-b/item.ts", "");
        write(&root, "src/fallback-item.ts", "");
        write(
            &root,
            "tsconfig.json",
            r#"{
              "compilerOptions": {
                "paths": {
                  "@/*": ["src/*"],
                  "@special/*": ["special/*"],
                  "@multi/*": ["fallback-a/*", "fallback-b/*", "src/*"],
                },
              },
            }"#,
        );

        assert_resolved(&root, "src/app.ts", "@special/thing", "special/thing.ts");
        assert_resolved(&root, "src/app.ts", "@/thing", "src/thing.ts");
        assert_resolved(&root, "src/app.ts", "@multi/item", "fallback-b/item.ts");
    }

    #[test]
    fn applies_base_url_relative_to_its_config_file() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/lib/feature.ts", "");
        write(&root, "src/components/Widget.tsx", "");
        write(
            &root,
            "tsconfig.json",
            r#"{"compilerOptions": {"baseUrl": "./src"}}"#,
        );

        assert_resolved(&root, "src/app.ts", "lib/feature", "src/lib/feature.ts");
        assert_resolved(
            &root,
            "src/app.ts",
            "components/Widget",
            "src/components/Widget.tsx",
        );
        assert_external(&root, "src/app.ts", "missing-package");
    }

    #[test]
    fn uses_nearest_jsconfig_and_supports_javascript_importers() {
        let (_sandbox, root) = fixture();
        write(&root, "packages/app/src/main.js", "");
        write(&root, "packages/app/src/local.ts", "");
        write(&root, "packages/other/main.js", "");
        write(&root, "root-src/value.ts", "");
        write(
            &root,
            "jsconfig.json",
            r#"{"compilerOptions": {"paths": {"@root/*": ["root-src/*"]}}}"#,
        );
        write(
            &root,
            "packages/app/jsconfig.json",
            r#"{"compilerOptions": {"paths": {"@local/*": ["src/*"]}}}"#,
        );

        assert_resolved(
            &root,
            "packages/app/src/main.js",
            "@local/local",
            "packages/app/src/local.ts",
        );
        assert_resolved(
            &root,
            "packages/other/main.js",
            "@root/value",
            "root-src/value.ts",
        );
    }

    #[test]
    fn extends_local_configs_with_extensionless_chain_and_arrays() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "configs/shared/lib.ts", "");
        write(&root, "configs/shared/direct.ts", "");
        write(
            &root,
            "configs/base.json",
            r#"{
              "compilerOptions": {
                "baseUrl": ".",
                "paths": {"@shared/*": ["shared/*"]},
              },
            }"#,
        );
        write(&root, "configs/mid.json", r#"{"extends": "./base"}"#);
        write(
            &root,
            "tsconfig.json",
            r#"{"extends": ["./configs/mid.json"]}"#,
        );

        assert_resolved(&root, "src/app.ts", "@shared/lib", "configs/shared/lib.ts");
        assert_resolved(
            &root,
            "src/app.ts",
            "shared/direct",
            "configs/shared/direct.ts",
        );
    }

    #[test]
    fn child_compiler_options_override_extended_configs() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "base-src/value.ts", "");
        write(&root, "src/own/value.ts", "");
        write(
            &root,
            "configs/base.json",
            r#"{
              "compilerOptions": {
                "baseUrl": "..",
                "paths": {"@/*": ["base-src/*"]},
              },
            }"#,
        );
        write(
            &root,
            "tsconfig.json",
            r#"{
              "extends": "./configs/base.json",
              "compilerOptions": {
                "baseUrl": "./src",
                "paths": {"@/*": ["own/*"]},
              },
            }"#,
        );

        assert_resolved(&root, "src/app.ts", "@/value", "src/own/value.ts");
    }

    #[test]
    fn handles_missing_and_cyclic_extends_and_keeps_own_options() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/source/index.ts", "");
        write(
            &root,
            "configs/cycle-a.json",
            r#"{"extends": "./cycle-b.json"}"#,
        );
        write(
            &root,
            "configs/cycle-b.json",
            r#"{"extends": "./cycle-a.json"}"#,
        );
        write(
            &root,
            "tsconfig.json",
            r#"{
              "extends": ["./configs/missing.json", "./configs/cycle-a.json"],
              "compilerOptions": {"baseUrl": "./src"},
            }"#,
        );

        assert_resolved(&root, "src/app.ts", "source", "src/source/index.ts");
        assert_external(&root, "src/app.ts", "no-such-package");
    }

    #[test]
    fn broken_config_falls_back_to_no_aliases_and_then_to_parent_config() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/util.ts", "");
        write(&root, "src/kit.ts", "");
        write(
            &root,
            "tsconfig.json",
            r#"{"compilerOptions": {"baseUrl": "src""#,
        );

        assert_resolved(&root, "src/app.ts", "./util", "src/util.ts");
        assert_external(&root, "src/app.ts", "util");

        write(
            &root,
            "tsconfig.json",
            r#"{"compilerOptions": {"paths": {"@/*": ["src/*"]}}}"#,
        );
        write(
            &root,
            "packages/broken/tsconfig.json",
            "{ definitely broken",
        );
        write(&root, "packages/broken/feature/main.ts", "");
        assert_resolved(
            &root,
            "packages/broken/feature/main.ts",
            "@/kit",
            "src/kit.ts",
        );

        // 同目录的 tsconfig 损坏后，继续尝试 jsconfig；它成为最近的有效配置。
        write(
            &root,
            "packages/broken/jsconfig.json",
            r#"{"compilerOptions": {"baseUrl": "../../src"}}"#,
        );
        assert_resolved(
            &root,
            "packages/broken/feature/main.ts",
            "kit",
            "src/kit.ts",
        );

        // 结构合法但字段类型错误时也不得 panic 或返回 Err。
        write(
            &root,
            "tsconfig.json",
            r#"{"compilerOptions": {"baseUrl": 42, "paths": []}}"#,
        );
        assert_resolved(&root, "src/app.ts", "./util", "src/util.ts");
        assert_external(&root, "src/app.ts", "util");
    }

    #[test]
    fn config_search_and_references_never_leave_the_workspace() {
        let (sandbox, root) = fixture();
        let parent = sandbox.path();
        write(
            parent,
            "tsconfig.json",
            r#"{
              "compilerOptions": {
                "baseUrl": ".",
                "paths": {"@leak/*": ["leak/*"]},
              },
            }"#,
        );
        write(parent, "leak/secret.ts", "");
        write(&root, "src/app.ts", "");

        // 父目录里的配置不能被读取；即使没有配置，裸包也仍是 external。
        assert_external(&root, "src/app.ts", "@leak/secret");
        assert_external(&root, "src/app.ts", "leak/secret");

        // 工作区内配置 extends 越界文件：忽略该 extends，不应用外部选项。
        write(&root, "tsconfig.json", r#"{"extends": "../tsconfig.json"}"#);
        assert_external(&root, "src/app.ts", "@leak/secret");
        assert_external(&root, "src/app.ts", "leak/secret");

        // paths / baseUrl 指向工作区外时必须返回 outside_workspace，而不是解析或读取外部文件。
        write(
            &root,
            "tsconfig.json",
            r#"{"compilerOptions": {"paths": {"@out/*": ["../leak/*"]}}}"#,
        );
        assert_unresolved(
            &root,
            "src/app.ts",
            "@out/secret",
            UnresolvedReason::OutsideWorkspace,
        );

        write(
            &root,
            "tsconfig.json",
            r#"{"compilerOptions": {"baseUrl": "../leak"}}"#,
        );
        assert_unresolved(
            &root,
            "src/app.ts",
            "secret",
            UnresolvedReason::OutsideWorkspace,
        );
    }

    #[test]
    fn classifies_bare_packages_urls_and_node_builtins_as_external() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        for specifier in [
            "react",
            "@scope/pkg",
            "lodash/fp",
            "node:fs",
            "node:fs/promises?raw",
            "https://example.com/a.ts",
            "http://localhost/a.ts",
            "data:text/javascript,export{}",
            "file:///tmp/a.ts",
            "virtual:my-module",
            "bun:test",
        ] {
            assert_external(&root, "src/app.ts", specifier);
        }
    }

    #[test]
    fn absolute_drive_unc_and_traversal_are_outside_workspace() {
        let (sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        let outside = sandbox.path().join("outside.ts");
        fs::write(&outside, "").unwrap();
        let outside_string = outside.to_string_lossy().replace('\\', "/");

        for specifier in [
            "../../outside.ts",
            "../../../outside.ts",
            "../../workspace/src/util.ts",
            ".\\..\\..\\outside.ts",
            "/outside.ts",
            "C:/outside.ts",
            r"C:\outside.ts",
            "C:relative.ts",
            r"\\server\share\file.ts",
            "//server/share/file.ts",
            r"\\?\C:\outside.ts",
        ] {
            assert_unresolved(
                &root,
                "src/app.ts",
                specifier,
                UnresolvedReason::OutsideWorkspace,
            );
        }
        assert_unresolved(
            &root,
            "src/app.ts",
            &outside_string,
            UnresolvedReason::OutsideWorkspace,
        );
    }

    #[test]
    fn blocks_git_node_modules_and_invalid_path_bytes() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/util.ts", "");
        write(&root, ".git/config.ts", "");
        write(&root, "node_modules/pkg/index.ts", "");
        write(&root, "src/node_modulesish/ok.ts", "");

        for specifier in [
            "../.git/config",
            "../.git/config.ts",
            "../.git",
            "../.GIT/config.ts",
            "../.git/../src/util.ts",
            "../node_modules/pkg/index.ts",
            "../node_modules/pkg",
        ] {
            assert_unresolved(&root, "src/app.ts", specifier, UnresolvedReason::Blocked);
        }
        assert_resolved(
            &root,
            "src/app.ts",
            "./node_modulesish/ok",
            "src/node_modulesish/ok.ts",
        );
        assert_unresolved(
            &root,
            "src/app.ts",
            "./util\0.ts",
            UnresolvedReason::Blocked,
        );
        assert_unresolved(
            &root,
            "src/app.ts",
            "./util.ts:stream",
            UnresolvedReason::Blocked,
        );
    }

    #[test]
    fn resolves_inside_symlinks_and_rejects_symlink_escapes() {
        let (sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "real/target.ts", "");
        write(&root, ".git/secret.ts", "");
        write(sandbox.path(), "outside.ts", "");
        write(sandbox.path(), "outside-dir/index.ts", "");

        let inside_link = root.join("src/inside-link.ts");
        if make_file_link(&root.join("real/target.ts"), &inside_link) {
            assert_resolved(&root, "src/app.ts", "./inside-link.ts", "real/target.ts");
            assert_resolved(&root, "src/app.ts", "./inside-link", "real/target.ts");
        }

        let git_link = root.join("src/git-link.ts");
        if make_file_link(&root.join(".git/secret.ts"), &git_link) {
            assert_unresolved(
                &root,
                "src/app.ts",
                "./git-link.ts",
                UnresolvedReason::Blocked,
            );
        }

        let escape_link = root.join("src/escape.ts");
        if make_file_link(&sandbox.path().join("outside.ts"), &escape_link) {
            assert_unresolved(
                &root,
                "src/app.ts",
                "./escape.ts",
                UnresolvedReason::OutsideWorkspace,
            );
            assert_unresolved(
                &root,
                "src/app.ts",
                "./escape",
                UnresolvedReason::OutsideWorkspace,
            );
        }

        let dir_link = root.join("src/linkdir");
        if make_dir_link(&sandbox.path().join("outside-dir"), &dir_link) {
            assert_unresolved(
                &root,
                "src/app.ts",
                "./linkdir",
                UnresolvedReason::OutsideWorkspace,
            );
            assert_unresolved(
                &root,
                "src/app.ts",
                "./linkdir/index.ts",
                UnresolvedReason::OutsideWorkspace,
            );
        }
    }

    #[test]
    fn preserves_spaces_and_chinese_characters() {
        let (_sandbox, root) = fixture();
        write(&root, "src/应用 入口.ts", "");
        write(&root, "src/目录 组件/按钮 组件.tsx", "");

        assert_resolved(
            &root,
            "src/应用 入口.ts",
            "./目录 组件/按钮 组件",
            "src/目录 组件/按钮 组件.tsx",
        );
        assert_resolved(
            &root,
            "src/应用 入口.ts",
            "./目录 组件/按钮 组件.tsx?raw#片段",
            "src/目录 组件/按钮 组件.tsx",
        );
        assert_resolved(
            &root,
            "src/应用 入口.ts",
            r".\目录 组件\按钮 组件",
            "src/目录 组件/按钮 组件.tsx",
        );
        assert_unresolved(
            &root,
            "src/应用 入口.ts",
            "./目录 组件/缺失 文件",
            UnresolvedReason::NotFound,
        );
    }

    #[test]
    fn rejects_invalid_importers() {
        let (_sandbox, root) = fixture();
        write(&root, "src/app.ts", "");
        write(&root, "src/data.json", "");
        write(&root, "src/style.css", "");

        for importer in [
            "",
            ".",
            "src",
            "/src/app.ts",
            "C:/src/app.ts",
            "../app.ts",
            "src/../app.ts",
            ".git/x.ts",
            "node_modules/x.ts",
            "src/data.json",
            "src/style.css",
        ] {
            assert!(
                resolve(&root, importer, "./missing").is_err(),
                "importer should be rejected: {importer:?}"
            );
        }
    }
}
