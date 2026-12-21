//! OpenAI 兼容 Chat Completions 客户端与 SSE 增量解析。
//!
//! 只使用 `model` / `messages` / `stream` / `max_tokens` 标准字段，不依赖
//! JSON Mode、工具调用或推理模型的专有字段。网络请求由 Rust 发起，密钥
//! 不会进入页面存储，错误信息也不会包含 Authorization 请求头。

use std::fmt;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{ACCEPT, CONTENT_TYPE};
use reqwest::redirect::Policy;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};

pub const CANCELLED_MESSAGE: &str = "AI 生成已取消";

/// 预留用于续写指令与上下文尾部的 token 上界；预算按字节保守计算。
pub const CONTINUATION_RESERVE_TOKENS: usize = 1024;
const SAFETY_TOKENS: usize = 256;
const CONNECT_TIMEOUT_SECONDS: u64 = 15;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: "system".into(),
            content: content.into(),
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".into(),
            content: content.into(),
        }
    }

    pub fn assistant(content: impl Into<String>) -> Self {
        Self {
            role: "assistant".into(),
            content: content.into(),
        }
    }
}

#[derive(Clone)]
pub struct ChatConfig {
    pub endpoint: String,
    pub model: String,
    pub key: Option<String>,
    pub context_window_tokens: u32,
    pub max_output_tokens: u32,
}

impl fmt::Debug for ChatConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ChatConfig")
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .field("key", &self.key.as_ref().map(|_| "<redacted>"))
            .field("context_window_tokens", &self.context_window_tokens)
            .field("max_output_tokens", &self.max_output_tokens)
            .finish()
    }
}

#[derive(Clone, Debug)]
pub struct ChatResult {
    pub text: String,
    pub finish_reason: Option<String>,
}

pub fn cancelled_error() -> AppError {
    AppError::State(CANCELLED_MESSAGE.into())
}

pub fn is_cancelled_error(error: &AppError) -> bool {
    error.to_string().contains(CANCELLED_MESSAGE)
}

/// 输入侧保守上界：以 UTF-8 字节数作为 token 上界，字节级回退分词器也不会超过它。
/// 该值只用于保证请求不超过窗口，不是内容截断上限。
pub fn conservative_tokens(text: &str) -> usize {
    text.len()
}

pub fn messages_tokens(messages: &[ChatMessage]) -> usize {
    messages
        .iter()
        .map(|m| conservative_tokens(&m.role) + conservative_tokens(&m.content) + 8)
        .sum()
}

/// 单次请求可用输入预算（保守 token 上界）。额外扣除续写指令的空间。
pub fn prompt_token_budget(config: &ChatConfig) -> usize {
    let window = config.context_window_tokens as usize;
    let output = config.max_output_tokens as usize;
    window
        .saturating_sub(output)
        .saturating_sub(SAFETY_TOKENS)
        .saturating_sub(CONTINUATION_RESERVE_TOKENS)
}

fn input_ceiling(config: &ChatConfig) -> usize {
    (config.context_window_tokens as usize)
        .saturating_sub(config.max_output_tokens as usize)
        .saturating_sub(SAFETY_TOKENS)
}

fn build_client() -> AppResult<Client> {
    // reqwest 使用 rustls-no-provider；显式安装进程级 ring provider，且不关闭证书校验。
    // 已安装过时 install_default 会返回错误，忽略即可。
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECONDS))
        .redirect(Policy::none())
        .build()
        .map_err(|e| AppError::State(format!("无法初始化 AI HTTP 客户端：{e}")))
}

#[derive(Serialize)]
struct ChatPayload<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    stream: bool,
    max_tokens: u32,
}

/// 发起一次 Chat Completions 请求；把每个 `delta.content` 回调出去。
pub async fn stream_chat_once<F>(
    config: &ChatConfig,
    messages: &[ChatMessage],
    cancel: &CancellationToken,
    mut on_delta: F,
) -> AppResult<ChatResult>
where
    F: FnMut(&str),
{
    if cancel.is_cancelled() {
        return Err(cancelled_error());
    }
    let client = build_client()?;
    let payload = ChatPayload {
        model: &config.model,
        messages,
        stream: true,
        max_tokens: config.max_output_tokens,
    };
    let mut request = client
        .post(&config.endpoint)
        .header(ACCEPT, "text/event-stream")
        .json(&payload);
    if let Some(key) = config.key.as_deref().filter(|key| !key.is_empty()) {
        request = request.bearer_auth(key);
    }
    // 尚未收到任何 HTTP 响应时的发送失败（包括代理/CDN 在 TLS 层提前断开且没有
    // close_notify）换一条新连接重试一次；读取响应开始后绝不重试，避免重复生成。
    let mut retry_request = request.try_clone();
    let response = loop {
        let sent = tokio::select! {
            _ = cancel.cancelled() => return Err(cancelled_error()),
            result = request.send() => result,
        };
        match sent {
            Ok(response) => break response,
            Err(_) if retry_request.is_some() => {
                tokio::select! {
                    _ = cancel.cancelled() => return Err(cancelled_error()),
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                }
                request = retry_request.take().expect("retry request must exist");
            }
            Err(error) => return Err(map_request_error(error)),
        }
    };
    let status = response.status();
    if !status.is_success() {
        let body = tokio::select! {
            _ = cancel.cancelled() => return Err(cancelled_error()),
            result = response.text() => result.unwrap_or_default(),
        };
        return Err(provider_error(status.as_u16(), &body));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("application/json") {
        let body = tokio::select! {
            _ = cancel.cancelled() => return Err(cancelled_error()),
            result = response.text() => result.map_err(map_request_error)?,
        };
        let value: Value = serde_json::from_str(&body)
            .map_err(|_| AppError::State("AI 服务返回了无法解析的 JSON 响应".into()))?;
        return parse_non_stream_response(&value, &mut on_delta);
    }

    let mut stream = response.bytes_stream();
    let mut decoder = SseDecoder::default();
    let mut text = String::new();
    let mut finish_reason: Option<String> = None;
    let mut done = false;
    'read: while !done {
        let next = tokio::select! {
            _ = cancel.cancelled() => return Err(cancelled_error()),
            item = stream.next() => item,
        };
        match next {
            Some(Ok(chunk)) => {
                for data in decoder.feed(&chunk) {
                    if data.trim() == "[DONE]" {
                        done = true;
                        break 'read;
                    }
                    apply_stream_data(&data, &mut text, &mut finish_reason, &mut on_delta)?;
                }
            }
            Some(Err(error)) => {
                return Err(map_request_error(error));
            }
            None => break,
        }
    }
    if !done {
        for data in decoder.finish() {
            if data.trim() == "[DONE]" {
                break;
            }
            apply_stream_data(&data, &mut text, &mut finish_reason, &mut on_delta)?;
        }
    }
    if finish_reason.is_none() && text.is_empty() {
        return Err(AppError::State(
            "AI 服务返回了空响应或中断的流，请重试或检查模型是否支持流式输出".into(),
        ));
    }
    Ok(ChatResult {
        text,
        finish_reason,
    })
}

fn apply_stream_data<F>(
    data: &str,
    text: &mut String,
    finish_reason: &mut Option<String>,
    on_delta: &mut F,
) -> AppResult<()>
where
    F: FnMut(&str),
{
    if data.trim().is_empty() {
        return Ok(());
    }
    let value: Value = serde_json::from_str(data).map_err(|_| {
        AppError::State("AI 流式响应包含无法解析的数据块，请检查服务是否兼容 OpenAI SSE".into())
    })?;
    if let Some(error) = value.get("error") {
        return Err(AppError::State(format!(
            "AI 服务在流中返回错误：{}",
            provider_error_message(error)
        )));
    }
    let Some(choice) = value
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
    else {
        // usage 块或其他兼容服务的元数据块没有 choices，忽略。
        return Ok(());
    };
    if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
        *finish_reason = Some(reason.to_string());
    }
    let delta = choice.get("delta").or_else(|| choice.get("message"));
    if let Some(content) = delta.and_then(|d| d.get("content")).and_then(content_text) {
        if !content.is_empty() {
            text.push_str(&content);
            on_delta(&content);
        }
    }
    Ok(())
}

fn content_text(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return Some(text.to_string());
    }
    // 少数兼容网关把 content 表示为 [{type:"text", text:"..."}]。
    value.as_array().map(|parts| {
        parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("")
    })
}

fn parse_non_stream_response<F>(value: &Value, on_delta: &mut F) -> AppResult<ChatResult>
where
    F: FnMut(&str),
{
    if let Some(error) = value.get("error") {
        return Err(AppError::State(format!(
            "AI 服务返回错误：{}",
            provider_error_message(error)
        )));
    }
    let choice = value
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
        .ok_or_else(|| {
            AppError::State("AI 服务返回了无法识别的响应（缺少 choices）".into())
        })?;
    let text = choice
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(content_text)
        .unwrap_or_default();
    if text.is_empty() {
        return Err(AppError::State("AI 服务返回了空消息".into()));
    }
    let finish_reason = choice
        .get("finish_reason")
        .and_then(Value::as_str)
        .map(str::to_string);
    on_delta(&text);
    Ok(ChatResult {
        text,
        finish_reason,
    })
}

/// 会自动续写 `finish_reason == "length"` 的完整调用。
///
/// 首次请求逐 delta 回调；续写请求无法保证各兼容服务不重复前缀，因此先合并、
/// 去除重叠，再把真正新增的内容回调一次。没有总字符、总轮数或总时长限制；
/// 只有模型在 `length` 情况下没有产生任何新内容时才报错，避免死循环。
#[allow(unused_assignments)]
pub async fn chat_completed<F>(
    config: &ChatConfig,
    messages: &[ChatMessage],
    cancel: &CancellationToken,
    mut on_delta: F,
) -> AppResult<ChatResult>
where
    F: FnMut(&str),
{
    let mut accumulated = String::new();
    let mut finish_reason: Option<String> = None;
    let mut first = true;
    loop {
        if cancel.is_cancelled() {
            return Err(cancelled_error());
        }
        let request_messages = if first {
            messages.to_vec()
        } else {
            continuation_messages(config, messages, &accumulated)?
        };
        let mut round_text = String::new();
        let result = if first {
            stream_chat_once(config, &request_messages, cancel, |delta| {
                round_text.push_str(delta);
                on_delta(delta);
            })
            .await?
        } else {
            let mut collect = |delta: &str| round_text.push_str(delta);
            stream_chat_once(config, &request_messages, cancel, &mut collect).await?
        };
        finish_reason = result.finish_reason.clone();
        if first {
            accumulated = result.text;
            first = false;
        } else {
            let addition = strip_repeat_overlap(&accumulated, &result.text);
            if addition.is_empty() {
                return Err(AppError::State(
                    "模型在达到单次输出上限后没有继续生成新内容，请提高 maxOutputTokens 或简化规则"
                        .into(),
                ));
            }
            accumulated.push_str(addition);
            on_delta(addition);
        }
        if finish_reason.as_deref() == Some("length") {
            if accumulated.is_empty() {
                return Err(AppError::State(
                    "模型输出因长度限制被截断且没有产生内容，请提高 maxOutputTokens".into(),
                ));
            }
            continue;
        }
        break;
    }
    Ok(ChatResult {
        text: accumulated,
        finish_reason,
    })
}

fn continuation_messages(
    config: &ChatConfig,
    original: &[ChatMessage],
    accumulated: &str,
) -> AppResult<Vec<ChatMessage>> {
    let instruction = "上一条回复因达到单次输出 token 上限而被截断。下面是已经输出内容的末尾片段。请从中断处直接继续输出，不要重复已经给出的任何内容，不要添加解释、前言或新的代码围栏。只输出剩余部分。";
    let base = messages_tokens(original);
    let instruction_cost = conservative_tokens(instruction) + 32;
    let ceiling = input_ceiling(config);
    if base + instruction_cost >= ceiling {
        return Err(AppError::State(
            "当前上下文窗口不足以携带续写所需的尾部提示，请提高 contextWindowTokens 或降低 maxOutputTokens"
                .into(),
        ));
    }
    let room = ceiling - base - instruction_cost;
    let tail = suffix_within_bytes(accumulated, room);
    let mut messages = original.to_vec();
    messages.push(ChatMessage::user(format!(
        "{instruction}\n\n[已输出内容尾部]\n{tail}\n[尾部结束]"
    )));
    Ok(messages)
}

fn suffix_within_bytes(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut start = text.len().saturating_sub(max_bytes);
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// 兼容服务续写时可能重复上一段尾部，合并时只保留新增后缀。
fn strip_repeat_overlap<'a>(accumulated: &str, continuation: &'a str) -> &'a str {
    let max = accumulated.len().min(continuation.len());
    let mut overlap = 0usize;
    for size in (1..=max).rev() {
        if !accumulated.is_char_boundary(accumulated.len() - size)
            || !continuation.is_char_boundary(size)
        {
            continue;
        }
        if accumulated.as_bytes()[accumulated.len() - size..] == continuation.as_bytes()[..size] {
            overlap = size;
            break;
        }
    }
    &continuation[overlap..]
}

fn map_request_error(error: reqwest::Error) -> AppError {
    let detail = error_detail(&error);
    if error.is_timeout() {
        AppError::State(format!("连接 AI 服务超时：{detail}"))
    } else if error.is_connect() {
        AppError::State(format!("无法连接 AI 服务，请检查服务地址和网络：{detail}"))
    } else if error.is_redirect() {
        AppError::State("AI 服务返回了重定向；为避免泄露密钥不跟随跳转，请直接填写最终服务地址".into())
    } else {
        AppError::State(format!("AI 请求失败：{detail}"))
    }
}

/// reqwest 的 Display 往往只有“error sending request”，真正的 TLS、代理或 I/O
/// 原因在 source 链中；把不重复的原因拼出来便于用户判断，同时不包含请求头或密钥。
fn error_detail(error: &dyn std::error::Error) -> String {
    let mut detail = error.to_string();
    let mut source = error.source();
    let mut depth = 0;
    while let Some(cause) = source {
        let text = cause.to_string();
        if !text.is_empty() && !detail.contains(&text) {
            detail.push_str("：");
            detail.push_str(&text);
        }
        source = cause.source();
        depth += 1;
        if depth >= 8 {
            break;
        }
    }
    detail
}

fn provider_error(status: u16, body: &str) -> AppError {
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| value.get("error").cloned().or_else(|| value.get("detail").cloned()))
        .map(|value| provider_error_message(&value))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| {
            let compact = body.split_whitespace().collect::<Vec<_>>().join(" ");
            let mut truncated: String = compact.chars().take(500).collect();
            if compact.chars().count() > 500 {
                truncated.push('…');
            }
            truncated
        });
    let prefix = match status {
        401 | 403 => "AI 服务鉴权失败，请检查 API Key 是否正确、是否有该模型权限",
        404 => "AI 服务地址或模型不存在，请检查服务地址和模型名称",
        429 => "AI 服务请求过于频繁或额度不足，请稍后重试或检查账户额度",
        500..=599 => "AI 服务暂时不可用，请稍后重试",
        _ => "AI 服务返回错误",
    };
    if detail.is_empty() {
        AppError::State(format!("{prefix}（HTTP {status}）"))
    } else {
        AppError::State(format!("{prefix}（HTTP {status}）：{detail}"))
    }
}

fn provider_error_message(value: &Value) -> String {
    let raw = value
        .as_str()
        .map(str::to_string)
        .or_else(|| {
            value
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| value.to_string());
    let compact = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut truncated: String = compact.chars().take(500).collect();
    if compact.chars().count() > 500 {
        truncated.push('…');
    }
    truncated
}

/// 增量 SSE 解码器：能处理任意分片、CR/LF/CRLF、多行 data 与 UTF-8 BOM。
#[derive(Default)]
pub struct SseDecoder {
    line: Vec<u8>,
    data: Vec<String>,
    pending_cr: bool,
    started: bool,
}

impl SseDecoder {
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for &byte in bytes {
            if self.pending_cr {
                self.pending_cr = false;
                if byte == b'\n' {
                    self.finish_line(&mut out);
                    continue;
                }
                self.finish_line(&mut out);
            }
            if byte == b'\r' {
                self.pending_cr = true;
            } else if byte == b'\n' {
                self.finish_line(&mut out);
            } else {
                self.line.push(byte);
            }
        }
        out
    }

    pub fn finish(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        if self.pending_cr {
            self.pending_cr = false;
            self.finish_line(&mut out);
        }
        if !self.line.is_empty() {
            self.finish_line(&mut out);
        }
        if !self.data.is_empty() {
            self.dispatch(&mut out);
        }
        out
    }

    fn finish_line(&mut self, out: &mut Vec<String>) {
        let mut line = std::mem::take(&mut self.line);
        if !self.started {
            self.started = true;
            if line.starts_with(&[0xEF, 0xBB, 0xBF]) {
                line.drain(..3);
            }
        }
        if line.is_empty() {
            self.dispatch(out);
            return;
        }
        if line[0] == b':' {
            return;
        }
        let text = String::from_utf8_lossy(&line);
        let (field, value) = match text.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (text.as_ref(), ""),
        };
        if field == "data" {
            self.data.push(value.to_string());
        }
    }

    fn dispatch(&mut self, out: &mut Vec<String>) {
        if !self.data.is_empty() {
            out.push(std::mem::take(&mut self.data).join("\n"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_decoder_handles_fragmentation_crlf_and_multiline_data() {
        let raw = "data: {\"a\":1}\r\n\r\ndata: first\ndata: second\n\n: keepalive\n\nevent: x\ndata: tail\n\n";
        let bytes = raw.as_bytes();
        for split in 0..bytes.len() {
            let mut decoder = SseDecoder::default();
            let mut events = decoder.feed(&bytes[..split]);
            events.extend(decoder.feed(&bytes[split..]));
            events.extend(decoder.finish());
            assert_eq!(
                events,
                vec!["{\"a\":1}", "first\nsecond", "tail"],
                "split at {split}"
            );
        }
    }

    #[test]
    fn sse_decoder_handles_split_utf8_and_no_trailing_blank_line() {
        let raw = "data: 你好世界\n\ndata: [DONE]";
        let bytes = raw.as_bytes();
        let mut decoder = SseDecoder::default();
        let mut events = Vec::new();
        for chunk in bytes.chunks(2) {
            events.extend(decoder.feed(chunk));
        }
        events.extend(decoder.finish());
        assert_eq!(events, vec!["你好世界", "[DONE]"]);
    }

    #[test]
    fn stream_chunk_parsing_takes_only_delta_content() {
        let mut text = String::new();
        let mut finish = None;
        let mut deltas = Vec::new();
        let mut callback = |delta: &str| deltas.push(delta.to_string());
        for raw in [
            r#"{"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}"#,
            r#"{"choices":[{"delta":{"content":"你"},"finish_reason":null}]}"#,
            r#"{"choices":[{"delta":{"content":"好"},"finish_reason":null}]}"#,
            r#"{"choices":[],"usage":{"total_tokens":3}}"#,
            r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
        ] {
            apply_stream_data(raw, &mut text, &mut finish, &mut callback).unwrap();
        }
        assert_eq!(text, "你好");
        assert_eq!(deltas, vec!["你", "好"]);
        assert_eq!(finish.as_deref(), Some("stop"));
    }

    #[test]
    fn non_stream_json_fallback_is_accepted() {
        let value: Value = serde_json::from_str(
            r#"{"choices":[{"message":{"role":"assistant","content":"完整消息"},"finish_reason":"stop"}]}"#,
        )
        .unwrap();
        let mut deltas = Vec::new();
        let result = parse_non_stream_response(&value, &mut |d| deltas.push(d.to_string())).unwrap();
        assert_eq!(result.text, "完整消息");
        assert_eq!(deltas, vec!["完整消息"]);
    }

    #[test]
    fn continuation_repeat_is_removed() {
        assert_eq!(strip_repeat_overlap("abcdef你好", "ef你好世界"), "世界");
        assert_eq!(strip_repeat_overlap("abc", "xyz"), "xyz");
    }

    #[test]
    fn completed_request_streams_and_continues_over_local_http() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for round in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut raw = Vec::new();
                let mut buffer = [0u8; 4096];
                let content_length = loop {
                    let read = stream.read(&mut buffer).unwrap();
                    raw.extend_from_slice(&buffer[..read]);
                    if let Some(headers_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let headers = String::from_utf8_lossy(&raw[..headers_end]).to_string();
                        let length = headers
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|value| value.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if raw.len() >= headers_end + 4 + length {
                            break length;
                        }
                    }
                };
                let headers_end = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
                while raw.len() < headers_end + content_length {
                    let read = stream.read(&mut buffer).unwrap();
                    raw.extend_from_slice(&buffer[..read]);
                }
                requests.push(String::from_utf8_lossy(&raw).to_string());
                let text = if round == 0 { "feat: 你好" } else { "好世界" };
                let reason = if round == 0 { "length" } else { "stop" };
                let chunk = serde_json::json!({
                    "choices": [{"delta": {"content": text}, "finish_reason": reason}]
                });
                let body = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
                stream.flush().unwrap();
            }
            requests
        });

        let config = ChatConfig {
            endpoint: format!("http://{address}/chat/completions"),
            model: "mock-model".into(),
            key: Some("test-key".into()),
            context_window_tokens: 8192,
            max_output_tokens: 1024,
        };
        let messages = vec![ChatMessage::system("system"), ChatMessage::user("hello")];
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let mut deltas = Vec::new();
        let result = runtime
            .block_on(chat_completed(
                &config,
                &messages,
                &CancellationToken::new(),
                |delta| deltas.push(delta.to_string()),
            ))
            .unwrap();
        assert_eq!(result.text, "feat: 你好世界");
        assert_eq!(result.finish_reason.as_deref(), Some("stop"));
        assert_eq!(deltas, vec!["feat: 你好", "世界"]);
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].contains("Bearer test-key"));
        assert!(requests[0].contains("\"stream\":true"));
        assert!(requests[0].contains("\"max_tokens\":1024"));
        assert!(requests[1].contains("请从中断处直接继续输出"));
        assert!(!requests[1].contains("Bearer test-key2"));
    }
}
