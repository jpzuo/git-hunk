//! AI 服务档案、规则与密钥存储。
//!
//! 非敏感配置保存在应用配置目录；密钥只保存在系统凭据库或当前进程内存中，
//! 不会写入 JSON，也不会通过命令返回值回传给前端。

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::Url;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};

pub const DEFAULT_CONTEXT_WINDOW_TOKENS: u32 = 32_768;
pub const DEFAULT_MAX_OUTPUT_TOKENS: u32 = 4_096;
const KEYRING_SERVICE: &str = "git-hunk.ai";

pub const CONFIG_VERSION: u32 = 2;

pub const DEFAULT_RULES: &str = "请为本次全部暂存改动撰写一条 Conventional Commit 提交信息。提交信息使用简体中文（代码标识符和必要技术术语保留原文）。主题简洁明确，说明用户可见的结果；正文说明改了什么、为什么以及影响，避免逐文件罗列。仅当本次改动确实包含对外行为、API、配置或数据格式的不兼容变化时，才写 BREAKING CHANGE，并说明受影响范围和迁移方式；不确定时不要声称破坏性更新。不要虚构 Issue、需求或未出现的改动。";

/// 多提交规划阶段的内置默认规则。旧版本会把它原样写入配置文件，升级后需自动迁移。
const LEGACY_MULTI_COMMIT_RULES: &str = "请根据本次所有改动自行判断需要几个提交，每个提交必须是一个逻辑内聚的完整变更：不要把同一功能或修复强拆，也不要仅因文件多、路径不同就硬合并。每个提交自身应尽可能完整、可构建、可独立理解；按依赖关系安排顺序，前一个提交不能依赖后一个提交才出现的代码。\n\n提交信息使用简体中文（代码标识符和必要技术术语保留原文）。主题简洁明确，说明用户可见的结果；正文说明改了什么、为什么以及影响，避免逐文件罗列。仅当该组改动确实包含对外行为、API、配置或数据格式的不兼容变化时，才写 BREAKING CHANGE，并说明受影响范围和迁移方式；不确定时不要声称破坏性更新。不要虚构 Issue、需求或未出现的改动。";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfile {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default = "default_context_window")]
    pub context_window_tokens: u32,
    #[serde(default = "default_max_output")]
    pub max_output_tokens: u32,
    /// 凭据库写入失败时置位：该档案的密钥仅在本进程内存中，下次启动不能读取旧凭据。
    #[serde(default)]
    pub key_in_memory_only: bool,
}

fn default_context_window() -> u32 {
    DEFAULT_CONTEXT_WINDOW_TOKENS
}

fn default_max_output() -> u32 {
    DEFAULT_MAX_OUTPUT_TOKENS
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileView {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub context_window_tokens: u32,
    pub max_output_tokens: u32,
    pub has_api_key: bool,
    /// "keychain" | "memory" | "none"
    pub key_storage: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettingsView {
    pub profiles: Vec<AiProfileView>,
    pub active_profile_id: Option<String>,
    pub rules: String,
    pub default_rules: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSaveProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default = "default_context_window")]
    pub context_window_tokens: u32,
    #[serde(default = "default_max_output")]
    pub max_output_tokens: u32,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedConfig {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    profiles: Vec<AiProfile>,
    #[serde(default)]
    active_profile_id: Option<String>,
    /// `Option` 用来区分“旧配置没有规则字段”和“用户主动清空规则”。
    #[serde(default)]
    rules: Option<String>,
}

#[derive(Clone, Debug)]
struct Secret {
    value: Option<String>,
    storage: &'static str,
}

impl Default for Secret {
    fn default() -> Self {
        Self {
            value: None,
            storage: "none",
        }
    }
}

#[derive(Clone)]
struct ProfileRecord {
    profile: AiProfile,
    secret: Secret,
}

struct Inner {
    profiles: Vec<ProfileRecord>,
    active_profile_id: Option<String>,
    rules: String,
}

/// 后端全局 AI 状态；由应用入口 `manage`，所有密钥只存在于这里与系统凭据库。
pub struct AiState {
    inner: Mutex<Inner>,
    config_path: PathBuf,
    jobs: Mutex<HashMap<String, (u64, CancellationToken)>>,
    job_sequence: AtomicU64,
}

#[derive(Clone, Debug)]
pub struct ResolvedProfile {
    pub profile: AiProfile,
    pub api_key: Option<String>,
    pub rules: String,
}

impl AiState {
    pub fn new(app: &AppHandle) -> Self {
        let dir = app
            .path()
            .app_config_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("git-hunk"));
        let config_path = dir.join("ai-profiles.json");
        Self::from_path(config_path)
    }

    pub(crate) fn from_path(config_path: PathBuf) -> Self {
        let mut inner = Inner {
            profiles: Vec::new(),
            active_profile_id: None,
            rules: DEFAULT_RULES.to_string(),
        };
        let persisted = read_persisted(&config_path);
        let mut migrated_rules = false;
        if let Some(config) = persisted {
            let (rules, migrated) = migrate_rules(config.rules);
            inner.rules = rules;
            migrated_rules = migrated;
            for profile in config.profiles {
                let secret = if profile.key_in_memory_only {
                    Secret::default()
                } else {
                    match keychain_read(&profile.id) {
                        Ok(Some(value)) if !value.is_empty() => Secret {
                            value: Some(value),
                            storage: "keychain",
                        },
                        _ => Secret::default(),
                    }
                };
                inner.profiles.push(ProfileRecord { profile, secret });
            }
            inner.active_profile_id = config.active_profile_id.filter(|id| {
                inner.profiles.iter().any(|record| &record.profile.id == id)
            });
            if inner.active_profile_id.is_none() {
                inner.active_profile_id = inner.profiles.first().map(|r| r.profile.id.clone());
            }
        }
        inner.profiles.sort_by(|a, b| a.profile.name.cmp(&b.profile.name));
        let state = Self {
            inner: Mutex::new(inner),
            config_path,
            jobs: Mutex::new(HashMap::new()),
            job_sequence: AtomicU64::new(1),
        };
        if migrated_rules {
            // 迁移后的规则立即写回；写入失败时内存中仍使用新默认规则。
            if let Ok(inner) = state.inner.lock() {
                let _ = persist_config(&state.config_path, &inner);
            }
        }
        state
    }

    pub(crate) fn begin_job(&self, request_id: &str) -> (u64, CancellationToken) {
        let sequence = self.job_sequence.fetch_add(1, Ordering::Relaxed);
        let token = CancellationToken::new();
        if let Ok(mut jobs) = self.jobs.lock() {
            if let Some((_, old)) = jobs.insert(request_id.to_string(), (sequence, token.clone())) {
                old.cancel();
            }
        }
        (sequence, token)
    }

    pub(crate) fn finish_job(&self, request_id: &str, sequence: u64) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if jobs
                .get(request_id)
                .map(|(running_sequence, _)| *running_sequence == sequence)
                .unwrap_or(false)
            {
                jobs.remove(request_id);
            }
        }
    }

    pub(crate) fn cancel_job(&self, request_id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if let Some((_, token)) = jobs.remove(request_id) {
                token.cancel();
            }
        }
    }

    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, Inner>> {
        self.inner
            .lock()
            .map_err(|_| AppError::State("AI 配置状态已损坏，请重启应用".into()))
    }

    fn persist_locked(&self, inner: &Inner) -> AppResult<()> {
        persist_config(&self.config_path, inner)
    }

    pub fn view(&self) -> AppResult<AiSettingsView> {
        let inner = self.lock()?;
        Ok(inner.view())
    }

    pub fn save_profile(&self, input: AiSaveProfileInput) -> AppResult<AiSettingsView> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::State("服务名称不能为空".into()));
        }
        let model = input.model.trim().to_string();
        if model.is_empty() {
            return Err(AppError::State("模型名称不能为空".into()));
        }
        let endpoint = normalize_base_url(&input.base_url)?;
        let (context_window_tokens, max_output_tokens) = validate_tokens(
            input.context_window_tokens,
            input.max_output_tokens,
        )?;
        if input.clear_api_key && input.api_key.as_deref().is_some_and(|k| !k.trim().is_empty()) {
            return Err(AppError::State("不能同时设置并清除 API Key".into()));
        }
        let new_key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .map(str::to_string);
        let mut inner = self.lock()?;
        let existing_index = input
            .id
            .as_deref()
            .filter(|id| !id.is_empty())
            .and_then(|id| inner.profiles.iter().position(|r| r.profile.id == id));

        let id = match (input.id.as_deref(), existing_index) {
            (Some(id), None) if !id.is_empty() => {
                return Err(AppError::State("要修改的 AI 服务不存在或已被删除".into()));
            }
            (Some(id), Some(_)) => id.to_string(),
            (Some(""), _) | (None, _) => new_profile_id(),
            (Some(id), None) => id.to_string(),
        };
        let old = existing_index.map(|i| inner.profiles[i].clone());
        let old_secret = old.as_ref().map(|r| r.secret.clone()).unwrap_or_default();
        let old_endpoint = old.as_ref().map(|r| r.profile.base_url.as_str());
        let will_have_key = if input.clear_api_key {
            false
        } else if new_key.is_some() {
            true
        } else {
            old_secret.value.is_some()
        };
        if will_have_key && is_insecure_remote(&endpoint) {
            return Err(AppError::State(
                "带密钥的 AI 服务必须使用 HTTPS；只有 localhost/127.0.0.1 等回环地址允许明文 HTTP"
                    .into(),
            ));
        }

        let mut secret = old_secret.clone();
        let mut in_memory_only = old
            .as_ref()
            .map(|r| r.profile.key_in_memory_only)
            .unwrap_or(false);

        if input.clear_api_key {
            if secret.storage == "keychain" {
                keychain_delete(&id).map_err(|e| {
                    AppError::State(format!("无法从系统凭据库删除 API Key：{e}"))
                })?;
            } else if in_memory_only {
                // 凭据库可能仍留有上次写入失败前的旧密钥，尽量清除；清除不了时保留跳过标记。
                let _ = keychain_delete(&id);
            }
            secret = Secret::default();
            in_memory_only = false;
        } else if let Some(key) = new_key.as_ref() {
            if old_endpoint.is_some_and(|old_url| origin_changed(old_url, &endpoint))
                && secret.value.is_some()
                && !input.clear_api_key
            {
                // 新密钥是明确给新端点输入的，可直接替换；这里不因地址变化拒绝。
            }
            match keychain_write(&id, key) {
                Ok(()) => {
                    secret = Secret {
                        value: Some(key.clone()),
                        storage: "keychain",
                    };
                    in_memory_only = false;
                }
                Err(_) => {
                    secret = Secret {
                        value: Some(key.clone()),
                        storage: "memory",
                    };
                    in_memory_only = true;
                }
            }
        } else if let Some(old_url) = old_endpoint {
            if secret.value.is_some() && origin_changed(old_url, &endpoint) {
                return Err(AppError::State(
                    "服务地址的协议、主机或端口已变更，请重新输入 API Key，或明确清除已保存的密钥"
                        .into(),
                ));
            }
        }

        let profile = AiProfile {
            id: id.clone(),
            name,
            base_url: endpoint,
            model,
            context_window_tokens,
            max_output_tokens,
            key_in_memory_only: in_memory_only,
        };
        if let Some(index) = existing_index {
            inner.profiles[index] = ProfileRecord { profile, secret };
        } else {
            inner.profiles.push(ProfileRecord { profile, secret });
            if inner.active_profile_id.is_none() {
                inner.active_profile_id = Some(id);
            }
        }
        inner.profiles.sort_by(|a, b| a.profile.name.cmp(&b.profile.name));
        self.persist_locked(&inner)?;
        Ok(inner.view())
    }

    pub fn delete_profile(&self, profile_id: &str) -> AppResult<AiSettingsView> {
        let mut inner = self.lock()?;
        let index = inner
            .profiles
            .iter()
            .position(|r| r.profile.id == profile_id)
            .ok_or_else(|| AppError::State("要删除的 AI 服务不存在或已被删除".into()))?;
        let record = inner.profiles.remove(index);
        if record.secret.storage == "keychain" {
            if let Err(e) = keychain_delete(profile_id) {
                inner.profiles.insert(index, record);
                return Err(AppError::State(format!(
                    "无法从系统凭据库清理 API Key，服务尚未删除：{e}"
                )));
            }
        } else if record.profile.key_in_memory_only {
            let _ = keychain_delete(profile_id);
        }
        if inner.active_profile_id.as_deref() == Some(profile_id) {
            inner.active_profile_id = inner.profiles.first().map(|r| r.profile.id.clone());
        }
        self.persist_locked(&inner)?;
        Ok(inner.view())
    }

    pub fn select_profile(&self, profile_id: &str) -> AppResult<AiSettingsView> {
        let mut inner = self.lock()?;
        if !inner.profiles.iter().any(|r| r.profile.id == profile_id) {
            return Err(AppError::State("要选择的 AI 服务不存在".into()));
        }
        inner.active_profile_id = Some(profile_id.to_string());
        self.persist_locked(&inner)?;
        Ok(inner.view())
    }

    pub fn save_rules(&self, rules: String) -> AppResult<AiSettingsView> {
        let mut inner = self.lock()?;
        inner.rules = rules;
        self.persist_locked(&inner)?;
        Ok(inner.view())
    }

    /// 只使用系统设置中当前选中的服务；生成请求不能再指定 profile。
    pub(crate) fn resolve_active_profile(&self) -> AppResult<ResolvedProfile> {
        let inner = self.lock()?;
        let id = inner.active_profile_id.clone().ok_or_else(|| {
            AppError::State("尚未配置 AI 服务，请先在左下角系统设置中配置".into())
        })?;
        let record = inner
            .profiles
            .iter()
            .find(|r| r.profile.id == id)
            .ok_or_else(|| {
                AppError::State(
                    "当前选中的 AI 服务不存在，请先在左下角系统设置中重新选择".into(),
                )
            })?;
        Ok(ResolvedProfile {
            profile: record.profile.clone(),
            api_key: record.secret.value.clone(),
            rules: inner.rules.clone(),
        })
    }
}

/// 旧配置的迁移：缺失、空白或旧多提交默认规则都换成新的单提交默认规则，
/// 用户写过的其他规则原样保留。
fn migrate_rules(stored: Option<String>) -> (String, bool) {
    match stored {
        Some(rules)
            if !rules.trim().is_empty() && rules.trim() != LEGACY_MULTI_COMMIT_RULES =>
        {
            (rules, false)
        }
        Some(_) | None => (DEFAULT_RULES.to_string(), true),
    }
}

impl Inner {
    fn view(&self) -> AiSettingsView {
        AiSettingsView {
            profiles: self
                .profiles
                .iter()
                .map(|record| AiProfileView {
                    id: record.profile.id.clone(),
                    name: record.profile.name.clone(),
                    base_url: record.profile.base_url.clone(),
                    model: record.profile.model.clone(),
                    context_window_tokens: record.profile.context_window_tokens,
                    max_output_tokens: record.profile.max_output_tokens,
                    has_api_key: record.secret.value.is_some(),
                    key_storage: if record.secret.value.is_some() {
                        record.secret.storage.to_string()
                    } else {
                        "none".to_string()
                    },
                })
                .collect(),
            active_profile_id: self.active_profile_id.clone(),
            rules: self.rules.clone(),
            default_rules: DEFAULT_RULES.to_string(),
        }
    }
}

fn read_persisted(path: &Path) -> Option<PersistedConfig> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(_) => return None,
    };
    match serde_json::from_str::<PersistedConfig>(&text) {
        Ok(config) => Some(config),
        Err(_) => {
            // 保留损坏的文件，避免新配置覆盖用户可恢复的数据。
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let _ = fs::rename(path, path.with_extension(format!("invalid-{stamp}.json")));
            None
        }
    }
}

fn persist_config(path: &Path, inner: &Inner) -> AppResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::State("AI 配置路径无效".into()))?;
    fs::create_dir_all(dir)
        .map_err(|e| AppError::State(format!("无法创建 AI 配置目录：{e}")))?;
    let persisted = PersistedConfig {
        version: CONFIG_VERSION,
        profiles: inner.profiles.iter().map(|r| r.profile.clone()).collect(),
        active_profile_id: inner.active_profile_id.clone(),
        rules: Some(inner.rules.clone()),
    };
    let bytes = serde_json::to_vec_pretty(&persisted)
        .map_err(|e| AppError::State(format!("无法序列化 AI 配置：{e}")))?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|e| AppError::State(format!("无法创建 AI 配置临时文件：{e}")))?;
    tmp.write_all(&bytes)
        .map_err(|e| AppError::State(format!("无法写入 AI 配置：{e}")))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| AppError::State(format!("无法同步 AI 配置：{e}")))?;
    tmp.persist(path)
        .map_err(|e| AppError::State(format!("无法保存 AI 配置：{}", e.error)))?;
    Ok(())
}

fn new_profile_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!(
        "profile-{nanos:x}-{:x}",
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

fn validate_tokens(context: u32, output: u32) -> AppResult<(u32, u32)> {
    if context < 512 {
        return Err(AppError::State(
            "上下文窗口不能小于 512 token，请调大 contextWindowTokens".into(),
        ));
    }
    if output == 0 || output >= context {
        return Err(AppError::State(
            "单次最大输出 token 必须大于 0 且小于上下文窗口".into(),
        ));
    }
    Ok((context, output))
}

/// 将用户填写的服务地址规范化为完整 Chat Completions 端点。
pub fn normalize_base_url(input: &str) -> AppResult<String> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::State("服务地址不能为空".into()));
    }
    let mut url = Url::parse(trimmed)
        .map_err(|_| AppError::State("服务地址格式不正确，请填写 http(s) 地址".into()))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(AppError::State("服务地址仅支持 http 或 https".into()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::State("服务地址不能内嵌账号或密码".into()));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(AppError::State(
            "服务地址不能包含查询参数或片段，请填写基础地址".into(),
        ));
    }
    if url.host_str().is_none() {
        return Err(AppError::State("服务地址缺少主机名".into()));
    }
    let path = url.path().trim_end_matches('/');
    if !path.ends_with("/chat/completions") {
        url.set_path(&format!("{path}/chat/completions"));
    }
    Ok(url.to_string().trim_end_matches('/').to_string())
}

fn url_origin(endpoint: &str) -> AppResult<(String, String, u16)> {
    let url = Url::parse(endpoint)
        .map_err(|_| AppError::State("已保存的服务地址格式无效，请重新填写".into()))?;
    let host = url
        .host_str()
        .ok_or_else(|| AppError::State("服务地址缺少主机名".into()))?
        .to_ascii_lowercase();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AppError::State("无法识别服务地址端口".into()))?;
    Ok((url.scheme().to_ascii_lowercase(), host, port))
}

pub fn origin_changed(old_endpoint: &str, new_endpoint: &str) -> bool {
    match (url_origin(old_endpoint), url_origin(new_endpoint)) {
        (Ok(a), Ok(b)) => a != b,
        _ => true,
    }
}

fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_matches(|c| c == '[' || c == ']').trim_end_matches('.');
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

fn is_insecure_remote(endpoint: &str) -> bool {
    match Url::parse(endpoint) {
        Ok(url) => {
            url.scheme() == "http"
                && !url.host_str().map(is_loopback_host).unwrap_or(false)
        }
        Err(_) => true,
    }
}

fn keychain_target(profile_id: &str) -> String {
    format!("{KEYRING_SERVICE}/{profile_id}")
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn keychain_read(profile_id: &str) -> Result<Option<String>, String> {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
    };
    let target = wide(&keychain_target(profile_id));
    let mut pointer: *mut CREDENTIALW = std::ptr::null_mut();
    let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut pointer) };
    if ok == 0 {
        let error = unsafe { GetLastError() };
        if error == ERROR_NOT_FOUND {
            return Ok(None);
        }
        return Err(format!("Windows 凭据读取失败（错误 {error}）"));
    }
    if pointer.is_null() {
        return Err("Windows 凭据读取返回空指针".into());
    }
    let result = unsafe {
        let credential = &*pointer;
        let bytes = if credential.CredentialBlob.is_null()
            || credential.CredentialBlobSize == 0
        {
            &[][..]
        } else {
            std::slice::from_raw_parts(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            )
        };
        let value = String::from_utf8(bytes.to_vec())
            .map_err(|_| "系统凭据库中的 API Key 不是有效的 UTF-8 文本".to_string())?;
        CredFree(pointer as *const std::ffi::c_void);
        Ok(Some(value))
    };
    result
}

#[cfg(not(windows))]
fn keychain_read(_profile_id: &str) -> Result<Option<String>, String> {
    Err("当前平台未接入系统凭据库".into())
}

#[cfg(windows)]
fn keychain_write(profile_id: &str, key: &str) -> Result<(), String> {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Security::Credentials::{
        CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };
    if key.as_bytes().len() > 2560 {
        return Err("API Key 超过 Windows 凭据库单个凭据的大小限制".into());
    }
    let mut target = wide(&keychain_target(profile_id));
    let mut username = wide("git-hunk");
    let mut blob = key.as_bytes().to_vec();
    let mut credential = CREDENTIALW::default();
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target.as_mut_ptr();
    credential.UserName = username.as_mut_ptr();
    credential.CredentialBlobSize = blob.len() as u32;
    credential.CredentialBlob = blob.as_mut_ptr();
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    let ok = unsafe { CredWriteW(&credential, 0) };
    blob.fill(0);
    if ok == 0 {
        return Err(format!(
            "Windows 凭据写入失败（错误 {}）",
            unsafe { GetLastError() }
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn keychain_write(_profile_id: &str, _key: &str) -> Result<(), String> {
    Err("当前平台未接入系统凭据库".into())
}

#[cfg(windows)]
fn keychain_delete(profile_id: &str) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
    let target = wide(&keychain_target(profile_id));
    let ok = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
    if ok == 0 {
        let error = unsafe { GetLastError() };
        if error == ERROR_NOT_FOUND {
            return Ok(());
        }
        return Err(format!("Windows 凭据删除失败（错误 {error}）"));
    }
    Ok(())
}

#[cfg(not(windows))]
fn keychain_delete(_profile_id: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_openai_compatible_urls() {
        assert_eq!(
            normalize_base_url(" https://api.example.com/v1/ ").unwrap(),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_base_url("https://api.example.com/v1/chat/completions").unwrap(),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_base_url("http://127.0.0.1:11434").unwrap(),
            "http://127.0.0.1:11434/chat/completions"
        );
    }

    #[test]
    fn rejects_unsafe_or_ambiguous_urls() {
        for bad in [
            "",
            "ftp://example.com/v1",
            "https://user:pass@example.com/v1",
            "https://example.com/v1?key=1",
            "https://example.com/v1#frag",
            "not a url",
        ] {
            assert!(normalize_base_url(bad).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn origin_changes_only_when_scheme_host_or_port_changes() {
        let base = "https://api.example.com/v1/chat/completions";
        assert!(!origin_changed(base, "https://api.example.com/v2/chat/completions"));
        assert!(origin_changed(base, "http://api.example.com/v1/chat/completions"));
        assert!(origin_changed(base, "https://api.example.com:8443/v1/chat/completions"));
        assert!(origin_changed(base, "https://other.example.com/v1/chat/completions"));
    }

    #[test]
    fn key_rule_blocks_non_loopback_plain_http() {
        assert!(is_insecure_remote("http://example.com/chat/completions"));
        assert!(!is_insecure_remote("http://127.0.0.1:8080/chat/completions"));
        assert!(!is_insecure_remote("http://localhost:8080/chat/completions"));
        assert!(!is_insecure_remote("http://[::1]:8080/chat/completions"));
        assert!(!is_insecure_remote("https://example.com/chat/completions"));
    }

    #[test]
    fn persisted_config_never_contains_secret_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ai-profiles.json");
        let state = AiState::from_path(path.clone());
        let input = AiSaveProfileInput {
            id: None,
            name: "Local".into(),
            base_url: "http://127.0.0.1:11434".into(),
            model: "m".into(),
            context_window_tokens: 8192,
            max_output_tokens: 1024,
            // 超过 Windows 单个凭据 blob 上限，强制走内存回退，避免测试污染真实凭据库。
            api_key: Some(format!("sk-secret-for-test-{}", "x".repeat(3000))),
            clear_api_key: false,
        };
        let view = state.save_profile(input).unwrap();
        assert_eq!(view.profiles[0].key_storage, "memory");
        assert!(view.profiles[0].has_api_key);
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains("sk-secret-for-test"));
        assert!(!text.contains("apiKey"));
    }

    #[test]
    fn migrates_legacy_and_empty_rules_but_preserves_custom_rules() {
        let legacy = LEGACY_MULTI_COMMIT_RULES.to_string();
        for stored in [None, Some(String::new()), Some(" \n\t ".into()), Some(legacy)] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("ai-profiles.json");
            let mut config = serde_json::json!({
                "version": 1,
                "profiles": [],
                "activeProfileId": null,
            });
            if let Some(rules) = stored {
                config["rules"] = serde_json::Value::String(rules);
            }
            fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();

            let state = AiState::from_path(path.clone());
            assert_eq!(state.view().unwrap().rules, DEFAULT_RULES);
            // 迁移后的规则立即写回，下一次启动不再依赖旧默认串。
            let persisted: serde_json::Value =
                serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(persisted["rules"], DEFAULT_RULES);
            assert_eq!(persisted["version"], CONFIG_VERSION);
        }

        let custom = "所有提交信息用英文，正文只列用户可见变化。";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ai-profiles.json");
        let config = serde_json::json!({
            "version": 1,
            "profiles": [],
            "activeProfileId": null,
            "rules": custom,
        });
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let state = AiState::from_path(path.clone());
        assert_eq!(state.view().unwrap().rules, custom);
        let persisted: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(persisted["rules"], custom);
    }

    #[test]
    fn missing_active_profile_has_actionable_chinese_error() {
        let dir = tempfile::tempdir().unwrap();
        let state = AiState::from_path(dir.path().join("ai-profiles.json"));
        let error = state.resolve_active_profile().unwrap_err().to_string();
        assert!(error.contains("尚未配置 AI 服务，请先在左下角系统设置中配置"));
    }
}
