mod tasks;
mod documents;
mod search;
mod drawing;
mod git;

use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    process::Command,
};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, Manager};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};
use uuid::Uuid;

const MARKER_FILE: &str = ".localnotes";
const PREFERENCES_FILE: &str = "libraries.json";
const FORMAT_VERSION: u32 = 1;
const MAX_RECENT_LIBRARIES: usize = 12;
const SELARITE_DIRECTORY: &str = ".selarite";
const TEMPLATE_DIRECTORY: &str = "templates";
const TAGS_FILE: &str = "tags.json";
const INDEX_FILE: &str = "index.json";
const INDEX_IGNORE_RULE: &str = ".selarite/index.json";
const FLASHCARDS_DIRECTORY: &str = "flashcards";
const FLASHCARD_FORMAT_VERSION: u32 = 1;
const LLM_SETTINGS_FILE: &str = "llm.json";
const WORKSPACE_SESSIONS_FILE: &str = "workspace-sessions.json";

const BLANK_TEMPLATE: &str = "";
const STUDY_TOPIC_TEMPLATE: &str = r#"## In brief

## Explanation in my own words

## Example

## Important details

## Open questions
"#;
const NEWS_TEMPLATE: &str = r#"## What happened

## Why it matters

## Facts

## My understanding

## Open questions
"#;
const REPOSITORY_TEMPLATE: &str = r#"## In brief

## What problem it solves

## Main concepts

## Architecture

## Important files and directories

## How it works

## How to run it

## Dependencies and requirements

## What is useful for me

## Open questions
"#;
const RUNBOOK_TEMPLATE: &str = r#"## Goal

## Context

## Prerequisites

## Steps

## Commands

## Verification

## Problems and fixes

## Rollback

## Last verified
"#;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryMarker {
    format_version: u32,
    library_id: String,
    display_name: String,
    created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentLibrary {
    path: String,
    display_name: String,
    last_opened_at: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    active_library_path: Option<String>,
    recent_libraries: Vec<RecentLibrary>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibrarySummary {
    path: String,
    display_name: String,
    created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryInspection {
    kind: String,
    library: Option<LibrarySummary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupState {
    active_library: Option<LibrarySummary>,
    recent_libraries: Vec<RecentLibrary>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspacePrimary {
    kind: String,
    path: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSession {
    collapsed_folders: Vec<String>,
    selected_path: Option<String>,
    open_primary: Option<WorkspacePrimary>,
    sidebar_scroll_top: f64,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSessions {
    libraries: HashMap<String, WorkspaceSession>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryEntry {
    path: String,
    name: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    children: Vec<LibraryEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentNote {
    path: String,
    name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteMetadata {
    id: String,
    title: String,
    tags: Vec<String>,
    sources: Vec<SourceEntry>,
    subtopics: Vec<String>,
    created: String,
    updated: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceEntry {
    title: String,
    source: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
struct TagCatalog {
    tags: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteDocument {
    path: String,
    content: String,
    metadata: NoteMetadata,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteSummary {
    id: String,
    path: String,
    title: String,
    tags: Vec<String>,
    brief: String,
    subtopics: Vec<String>,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryIndex {
    version: u32,
    notes: Vec<IndexedNote>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexedNote {
    id: String,
    path: String,
    title: String,
    tags: Vec<String>,
    brief: String,
    subtopics: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct McpConnectionConfig {
    command: String,
    args: Vec<String>,
    library_path: String,
    access: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LlmSettings {
    provider: String,
    base_url: String,
    model: String,
    configured: bool,
    #[serde(default)]
    api_key: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmSettingsInput {
    provider: String,
    base_url: String,
    model: String,
    api_key: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LlmSettingsView {
    provider: String,
    base_url: String,
    model: String,
    configured: bool,
    api_key: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LlmConnection {
    settings: LlmSettingsView,
    models: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatMessage {
    role: String,
    content: String,
    created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatSummary {
    content: String,
    covered_messages: usize,
    created_at: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteChat {
    messages: Vec<ChatMessage>,
    summary: Option<ChatSummary>,
    #[serde(default)]
    context_tokens: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Flashcard {
    id: String,
    note_id: String,
    question: String,
    answer: String,
    created_at: String,
    updated_at: String,
    due_at: Option<String>,
    interval_days: u32,
    repetitions: u32,
    lapses: u32,
    last_rating: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct FlashcardCollection {
    format_version: u32,
    note_id: String,
    revision: u64,
    cards: Vec<Flashcard>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DueFlashcard {
    card: Flashcard,
    note_path: String,
    note_title: String,
    collection_revision: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatRequest {
    path: String,
    note_path: String,
    note_content: String,
    prompt: String,
    model: String,
    web_search: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatStreamEvent {
    event: String,
    content: String,
}

struct GeneratedChatResponse {
    content: String,
    total_tokens: Option<u64>,
}

fn now() -> Result<String, String> {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(|error| format!("Could not create timestamp: {error}"))
}

fn preferences_path(app: &AppHandle) -> Result<PathBuf, String> {
    let config_dir = app.path().app_config_dir().map_err(|error| {
        format!("Could not locate the Selarite configuration directory: {error}")
    })?;

    fs::create_dir_all(&config_dir).map_err(|error| {
        format!("Could not create the Selarite configuration directory: {error}")
    })?;

    Ok(config_dir.join(PREFERENCES_FILE))
}

fn load_preferences(app: &AppHandle) -> Result<Preferences, String> {
    let path = preferences_path(app)?;
    if !path.exists() {
        return Ok(Preferences::default());
    }

    let contents = fs::read_to_string(&path)
        .map_err(|error| format!("Could not read Selarite preferences: {error}"))?;

    Ok(serde_json::from_str(&contents).unwrap_or_default())
}

fn save_preferences(app: &AppHandle, preferences: &Preferences) -> Result<(), String> {
    let body = serde_json::to_string_pretty(preferences)
        .map_err(|error| format!("Could not encode Selarite preferences: {error}"))?;
    fs::write(preferences_path(app)?, body)
        .map_err(|error| format!("Could not save Selarite preferences: {error}"))
}

fn workspace_sessions_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_config_dir().map_err(|error| {
        format!("Could not locate the Selarite configuration directory: {error}")
    })?;
    fs::create_dir_all(&directory).map_err(|error| {
        format!("Could not create the Selarite configuration directory: {error}")
    })?;
    Ok(directory.join(WORKSPACE_SESSIONS_FILE))
}

fn load_workspace_sessions(app: &AppHandle) -> Result<WorkspaceSessions, String> {
    let path = workspace_sessions_path(app)?;
    if !path.exists() {
        return Ok(WorkspaceSessions::default());
    }
    let contents = fs::read_to_string(&path)
        .map_err(|error| format!("Could not read Selarite workspace sessions: {error}"))?;
    Ok(serde_json::from_str(&contents).unwrap_or_default())
}

fn save_workspace_sessions(app: &AppHandle, sessions: &WorkspaceSessions) -> Result<(), String> {
    let body = serde_json::to_string_pretty(sessions)
        .map_err(|error| format!("Could not encode Selarite workspace sessions: {error}"))?;
    let path = workspace_sessions_path(app)?;
    let temporary = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|error| format!("Could not create workspace session temporary file: {error}"))?;
    let result = file
        .write_all(body.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    if let Err(error) = result.and_then(|_| fs::rename(&temporary, &path)) {
        let _ = fs::remove_file(&temporary);
        return Err(format!(
            "Could not save Selarite workspace sessions: {error}"
        ));
    }
    Ok(())
}

fn llm_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_config_dir().map_err(|error| {
        format!("Could not locate the Selarite configuration directory: {error}")
    })?;
    fs::create_dir_all(&directory).map_err(|error| {
        format!("Could not create the Selarite configuration directory: {error}")
    })?;
    Ok(directory.join(LLM_SETTINGS_FILE))
}

fn default_llm_settings() -> LlmSettings {
    LlmSettings {
        provider: "openai".to_owned(),
        base_url: "https://api.openai.com/v1".to_owned(),
        model: String::new(),
        configured: false,
        api_key: String::new(),
    }
}

fn load_llm_settings(app: &AppHandle) -> Result<LlmSettings, String> {
    let path = llm_settings_path(app)?;
    let mut settings = if path.is_file() {
        fs::read_to_string(path)
            .ok()
            .and_then(|value| serde_json::from_str::<LlmSettings>(&value).ok())
            .unwrap_or_else(default_llm_settings)
    } else {
        default_llm_settings()
    };
    settings.configured = !settings.api_key.is_empty();
    Ok(settings)
}

fn llm_settings_view(settings: LlmSettings) -> LlmSettingsView {
    LlmSettingsView {
        provider: settings.provider,
        base_url: settings.base_url,
        model: settings.model,
        configured: settings.configured,
        api_key: settings.api_key,
    }
}

fn save_llm_settings(app: &AppHandle, input: LlmSettingsInput) -> Result<LlmSettings, String> {
    let existing = load_llm_settings(app)?;
    let provider = if input.provider == "compatible" {
        "compatible"
    } else {
        "openai"
    }
    .to_owned();
    let base_url = input.base_url.trim().trim_end_matches('/').to_owned();
    let model = input.model.trim().to_owned();
    if base_url.is_empty() {
        return Err("Enter an API base URL.".to_owned());
    }
    let api_key = input
        .api_key
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or(existing.api_key);
    let settings = LlmSettings {
        provider,
        base_url,
        model,
        configured: !api_key.is_empty(),
        api_key,
    };
    fs::write(
        llm_settings_path(app)?,
        serde_json::to_string_pretty(&settings)
            .map_err(|error| format!("Could not encode LLM settings: {error}"))?,
    )
    .map_err(|error| format!("Could not save LLM settings: {error}"))?;
    Ok(settings)
}

fn llm_api_key(settings: &LlmSettings) -> Result<&str, String> {
    (!settings.api_key.is_empty())
        .then_some(settings.api_key.as_str())
        .ok_or_else(|| "Add an API key in Settings before using chat.".to_owned())
}

fn api_endpoint(base_url: &str, route: &str) -> String {
    format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        route.trim_start_matches('/')
    )
}

fn network_error(endpoint: &str, error: &reqwest::Error) -> String {
    let mut chain = vec![error.to_string()];
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        chain.push(cause.to_string());
        source = cause.source();
    }
    format!("Request to {endpoint} failed: {}", chain.join(" -> "))
}

async fn api_error(response: reqwest::Response) -> String {
    let status = response.status();
    let endpoint = response.url().to_string();
    let body = match response.text().await {
        Ok(body) => body,
        Err(error) => return network_error(&endpoint, &error),
    };
    let message = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(|message| message.as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| body.trim().to_owned());
    if message.is_empty() {
        format!("HTTP {status} from {endpoint}. Response body was empty.")
    } else {
        format!("HTTP {status} from {endpoint}: {message}\nResponse body: {body}")
    }
}

fn openai_response_body(
    model: &str,
    messages: serde_json::Value,
    web_search: bool,
) -> serde_json::Value {
    let input = messages.as_array().cloned().unwrap_or_default();
    let mut body = serde_json::json!({ "model": model, "input": input });
    if web_search {
        body["tools"] = serde_json::json!([{ "type": "web_search" }]);
    }
    body
}

async fn count_input_tokens(
    settings: &LlmSettings,
    messages: serde_json::Value,
) -> Result<u64, String> {
    if settings.provider != "openai" {
        return Err("Exact context counting is only available for the OpenAI provider.".to_owned());
    }
    if settings.model.trim().is_empty() {
        return Err("Choose a model in Settings before counting context tokens.".to_owned());
    }
    let endpoint = api_endpoint(&settings.base_url, "responses/input_tokens");
    let response = reqwest::Client::new()
        .post(&endpoint)
        .bearer_auth(llm_api_key(settings)?)
        .json(&openai_response_body(&settings.model, messages, false))
        .send()
        .await
        .map_err(|error| network_error(&endpoint, &error))?;
    if !response.status().is_success() {
        return Err(api_error(response).await);
    }
    let payload = response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| network_error(&endpoint, &error))?;
    payload
        .get("input_tokens")
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| {
            format!(
                "The token count response from {endpoint} did not contain input_tokens.\nResponse body: {payload}"
            )
        })
}

async fn generate_chat_response(
    settings: &LlmSettings,
    messages: serde_json::Value,
    web_search: bool,
    on_event: Option<&Channel<ChatStreamEvent>>,
) -> Result<GeneratedChatResponse, String> {
    if settings.model.trim().is_empty() {
        return Err("Choose a model in Settings before using chat.".to_owned());
    }
    let (route, body) = if settings.provider == "openai" {
        let mut body = openai_response_body(&settings.model, messages, web_search);
        body["stream"] = serde_json::Value::Bool(true);
        ("responses", body)
    } else {
        if web_search {
            return Err("Web search is only available with the OpenAI provider.".to_owned());
        }
        (
            "chat/completions",
            serde_json::json!({ "model": settings.model, "messages": messages, "temperature": 0.2, "stream": true, "stream_options": { "include_usage": true } }),
        )
    };
    let endpoint = api_endpoint(&settings.base_url, route);
    let response = reqwest::Client::new()
        .post(&endpoint)
        .bearer_auth(llm_api_key(settings)?)
        .json(&body)
        .send()
        .await
        .map_err(|error| network_error(&endpoint, &error))?;
    if !response.status().is_success() {
        return Err(api_error(response).await);
    }
    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut pending_bytes = Vec::new();
    let mut content = String::new();
    let mut total_tokens = None;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| network_error(&endpoint, &error))?;
        pending_bytes.extend_from_slice(&chunk);
        loop {
            match std::str::from_utf8(&pending_bytes) {
                Ok(text) => {
                    buffer.push_str(text);
                    pending_bytes.clear();
                    break;
                }
                Err(error) if error.error_len().is_none() => {
                    let valid = error.valid_up_to();
                    if valid > 0 {
                        buffer.push_str(std::str::from_utf8(&pending_bytes[..valid]).map_err(
                            |decode_error| {
                                format!(
                                    "Could not decode the UTF-8 stream from {endpoint}: {decode_error}"
                                )
                            },
                        )?);
                        pending_bytes.drain(..valid);
                    }
                    break;
                }
                Err(error) => {
                    return Err(format!(
                        "Could not decode the UTF-8 stream from {endpoint}: {error}"
                    ));
                }
            }
        }
        if buffer.contains("\r\n") {
            buffer = buffer.replace("\r\n", "\n");
        }
        while let Some(boundary) = buffer.find("\n\n") {
            let event = buffer[..boundary].to_owned();
            buffer.drain(..boundary + 2);
            for data in event.lines().filter_map(|line| line.strip_prefix("data:")) {
                let data = data.trim_start();
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                let payload = serde_json::from_str::<serde_json::Value>(data).map_err(|error| {
                    format!(
                        "Could not decode a streaming event from {endpoint}: {error}\nEvent data: {data}"
                    )
                })?;
                let event_type = payload
                    .get("type")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default();
                if event_type == "error"
                    || event_type == "response.failed"
                    || payload.get("error").is_some()
                {
                    return Err(format!(
                        "Streaming error from {endpoint}: {}",
                        serde_json::to_string_pretty(&payload)
                            .unwrap_or_else(|_| payload.to_string())
                    ));
                }
                if settings.provider == "openai" && event_type == "response.completed" {
                    total_tokens = payload
                        .pointer("/response/usage/total_tokens")
                        .and_then(serde_json::Value::as_u64);
                } else if settings.provider != "openai" {
                    if let Some(value) = payload
                        .pointer("/usage/total_tokens")
                        .and_then(serde_json::Value::as_u64)
                    {
                        total_tokens = Some(value);
                    }
                }
                let delta = if settings.provider == "openai" {
                    (event_type == "response.output_text.delta")
                        .then(|| payload.get("delta").and_then(serde_json::Value::as_str))
                        .flatten()
                } else {
                    payload
                        .pointer("/choices/0/delta/content")
                        .and_then(serde_json::Value::as_str)
                };
                if let Some(delta) = delta.filter(|delta| !delta.is_empty()) {
                    content.push_str(delta);
                    if let Some(channel) = on_event {
                        channel
                            .send(ChatStreamEvent {
                                event: "delta".to_owned(),
                                content: delta.to_owned(),
                            })
                            .map_err(|error| {
                                format!(
                                    "Could not deliver the streamed response to the chat: {error}"
                                )
                            })?;
                    }
                }
            }
        }
    }
    if !pending_bytes.is_empty() {
        return Err(format!(
            "The UTF-8 stream from {endpoint} ended in the middle of a character."
        ));
    }
    let content = content.trim().to_owned();
    if content.is_empty() {
        return Err("The LLM returned an empty response.".to_owned());
    }
    Ok(GeneratedChatResponse {
        content,
        total_tokens,
    })
}

fn supports_chat_completions(model_id: &str) -> bool {
    let id = model_id.to_lowercase();
    if id == "gpt-3.5-turbo-instruct" {
        return false;
    }
    ![
        "embedding",
        "text-",
        "davinci",
        "curie",
        "babbage",
        "ada",
        "tts",
        "whisper",
        "transcrib",
        "speech",
        "dall-e",
        "image",
        "sora",
        "moderation",
        "realtime",
        "search",
        "health",
        "medical",
    ]
    .iter()
    .any(|excluded| id.contains(excluded))
}

const CURRENT_OPENAI_CHAT_MODELS: [&str; 10] = [
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-terra",
    "gpt-6.1-sol",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
];

fn current_openai_model_priority(model_id: &str) -> Option<usize> {
    CURRENT_OPENAI_CHAT_MODELS
        .iter()
        .position(|current| current.eq_ignore_ascii_case(model_id))
}

async fn provider_models_with_key(
    settings: &LlmSettings,
    api_key: &str,
) -> Result<Vec<String>, String> {
    let endpoint = api_endpoint(&settings.base_url, "models");
    let response = reqwest::Client::new()
        .get(&endpoint)
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|error| network_error(&endpoint, &error))?;
    if !response.status().is_success() {
        return Err(api_error(response).await);
    }
    let payload = response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| format!("Could not read the provider model list: {error}"))?;
    let mut models = payload
        .get("data")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|model| model.get("id").and_then(serde_json::Value::as_str))
        .filter(|model| {
            if settings.provider == "openai" {
                current_openai_model_priority(model).is_some()
            } else {
                supports_chat_completions(model)
            }
        })
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if settings.provider == "openai" {
        models.sort_by_key(|model| current_openai_model_priority(model).unwrap_or(usize::MAX));
    } else {
        models.sort_by_key(|model| model.to_lowercase());
    }
    models.dedup();
    if models.is_empty() {
        return Err("The provider did not return any models.".to_owned());
    }
    Ok(models)
}

async fn provider_models(settings: &LlmSettings) -> Result<Vec<String>, String> {
    provider_models_with_key(settings, llm_api_key(settings)?).await
}

fn library_marker(path: &Path) -> Result<LibraryMarker, String> {
    let marker_path = path.join(MARKER_FILE);
    let content = fs::read_to_string(&marker_path)
        .map_err(|error| format!("Could not read {}: {error}", marker_path.display()))?;
    serde_json::from_str(&content).map_err(|error| {
        format!(
            "{} is not a valid Selarite library marker: {error}",
            marker_path.display()
        )
    })
}

fn inspect_library_path(path: &Path) -> Result<LibraryInspection, String> {
    if !path.is_dir() {
        return Err("The selected path is not a folder.".to_owned());
    }

    let marker_path = path.join(MARKER_FILE);
    if !marker_path.exists() {
        return Ok(LibraryInspection {
            kind: "notLibrary".to_owned(),
            library: None,
        });
    }

    let marker = match library_marker(path) {
        Ok(marker) if marker.format_version == FORMAT_VERSION => marker,
        Ok(_) | Err(_) => {
            return Ok(LibraryInspection {
                kind: "needsRepair".to_owned(),
                library: None,
            });
        }
    };

    if !path.join(".git").exists() {
        return Ok(LibraryInspection {
            kind: "needsRepair".to_owned(),
            library: None,
        });
    }

    Ok(LibraryInspection {
        kind: "valid".to_owned(),
        library: Some(LibrarySummary {
            path: path.to_string_lossy().into_owned(),
            display_name: marker.display_name,
            created_at: marker.created_at,
        }),
    })
}

fn add_recent_library(app: &AppHandle, library: &LibrarySummary) -> Result<(), String> {
    let mut preferences = load_preferences(app)?;
    let opened_at = now()?;

    preferences
        .recent_libraries
        .retain(|entry| entry.path != library.path);
    preferences.recent_libraries.insert(
        0,
        RecentLibrary {
            path: library.path.clone(),
            display_name: library.display_name.clone(),
            last_opened_at: opened_at,
        },
    );
    preferences.recent_libraries.truncate(MAX_RECENT_LIBRARIES);
    preferences.active_library_path = Some(library.path.clone());
    save_preferences(app, &preferences)
}

fn activate_library(app: &AppHandle, path: &Path) -> Result<LibrarySummary, String> {
    let inspection = inspect_library_path(path)?;
    let library = inspection
        .library
        .filter(|_| inspection.kind == "valid")
        .ok_or_else(|| "This is not a Selarite library.".to_owned())?;

    add_recent_library(app, &library)?;
    Ok(library)
}

fn safe_directory_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err("Choose a valid library folder name.".to_owned());
    }
    Ok(name)
}

pub(crate) fn write_atomic_no_replace(path: &Path, data: &str) -> Result<(), String> {
    let temporary = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|error| format!("Could not create temporary file: {error}"))?;
    let result = file
        .write_all(data.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    if let Err(error) = result.and_then(|_| fs::hard_link(&temporary, path)) {
        let _ = fs::remove_file(&temporary);
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(
                "A note or task document with this name already exists in this folder.".to_owned(),
            );
        }
        return Err(format!("Could not create the note: {error}"));
    }
    let _ = fs::remove_file(&temporary);
    Ok(())
}

fn move_file_no_replace(source: &Path, target: &Path) -> Result<(), String> {
    fs::hard_link(source, target).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "A note or task document with this name already exists in this folder.".to_owned()
        } else {
            format!("Could not rename note: {error}")
        }
    })?;
    fs::remove_file(source).map_err(|error| format!("Could not rename note: {error}"))
}

fn same_filename_entry(source: &Path, target: &Path) -> Result<bool, String> {
    let io = |error| format!("Could not check the note filename: {error}");
    if !fs::symlink_metadata(source).map_err(io)?.is_file()
        || !fs::symlink_metadata(target).map_err(io)?.is_file()
        || !same_file::is_same_file(source, target).map_err(io)?
    {
        return Ok(false);
    }
    let directory = source.parent().ok_or("The note has no parent folder.")?;
    let mut has_source = false;
    let mut has_target = false;
    for entry in fs::read_dir(directory).map_err(io)? {
        let name = entry.map_err(io)?.file_name();
        has_source |= Some(name.as_os_str()) == source.file_name();
        has_target |= Some(name.as_os_str()) == target.file_name();
    }
    // Distinct hard-link entries can share an inode, too.
    Ok(!(has_source && has_target))
}

fn rename_note_case(source: &Path, target: &Path) -> Result<(), String> {
    let source_chat = source.with_extension("chat.json");
    let target_chat = target.with_extension("chat.json");
    let has_chat = source_chat.exists();
    if has_chat && target_chat.exists() && !same_filename_entry(&source_chat, &target_chat)? {
        return Err("A conversation with this name already exists in this folder.".into());
    }
    fs::rename(source, target).map_err(|error| format!("Could not rename note: {error}"))?;
    if has_chat {
        if let Err(error) = fs::rename(&source_chat, &target_chat) {
            let rollback = fs::rename(target, source);
            return Err(match rollback {
                Ok(()) => format!("Could not rename the note's conversation: {error}"),
                Err(rollback) => format!("Could not rename the note's conversation: {error}. Could not restore the previous note filename: {rollback}"),
            });
        }
    }
    Ok(())
}

fn run_git(path: &Path, arguments: &[&str]) -> Result<(), String> {
    let output = Command::new("git")
        .current_dir(path)
        .args(arguments)
        .output()
        .map_err(|error| format!("Could not run Git: {error}"))?;

    if output.status.success() {
        return Ok(());
    }

    let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    Err(if error.is_empty() {
        "Git could not complete the operation.".to_owned()
    } else {
        error
    })
}

fn move_to_trash(path: &Path) -> Result<(), String> {
    let escaped_path = path
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let script = format!("tell application \"Finder\" to delete POSIX file \"{escaped_path}\"");
    let status = Command::new("osascript")
        .args(["-e", &script])
        .status()
        .map_err(|error| format!("Could not move item to Trash: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Could not move item to Trash.".to_owned())
    }
}

fn directory_contains_files(path: &Path) -> Result<bool, String> {
    for entry in fs::read_dir(path).map_err(|error| format!("Could not inspect folder: {error}"))? {
        let entry = entry.map_err(|error| format!("Could not inspect folder entry: {error}"))?;
        let entry_path = entry.path();
        if entry
            .file_type()
            .map_err(|error| format!("Could not inspect folder entry: {error}"))?
            .is_file()
        {
            return Ok(true);
        }
        if entry_path.is_dir() && directory_contains_files(&entry_path)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn templates_path(library_path: &Path) -> PathBuf {
    library_path
        .join(SELARITE_DIRECTORY)
        .join(TEMPLATE_DIRECTORY)
}

fn tags_path(library_path: &Path) -> PathBuf {
    library_path.join(SELARITE_DIRECTORY).join(TAGS_FILE)
}
fn index_path(library_path: &Path) -> PathBuf {
    library_path.join(SELARITE_DIRECTORY).join(INDEX_FILE)
}

fn load_tags(library_path: &Path) -> Result<TagCatalog, String> {
    let path = tags_path(library_path);
    if !path.exists() {
        return Ok(TagCatalog::default());
    }
    let value =
        fs::read_to_string(path).map_err(|error| format!("Could not read tag catalog: {error}"))?;
    serde_json::from_str(&value).map_err(|error| format!("Could not read tag catalog: {error}"))
}

fn save_tags(library_path: &Path, catalog: &TagCatalog) -> Result<(), String> {
    fs::create_dir_all(library_path.join(SELARITE_DIRECTORY))
        .map_err(|error| format!("Could not create Selarite data directory: {error}"))?;
    fs::write(
        tags_path(library_path),
        serde_json::to_string_pretty(catalog).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("Could not save tag catalog: {error}"))
}

fn ensure_default_templates(library_path: &Path) -> Result<(), String> {
    let directory = templates_path(library_path);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Could not create the template directory: {error}"))?;

    for (name, content) in [
        ("Blank note.md", BLANK_TEMPLATE),
        ("Study topic.md", STUDY_TOPIC_TEMPLATE),
        ("News.md", NEWS_TEMPLATE),
        ("Repository.md", REPOSITORY_TEMPLATE),
        ("Runbook.md", RUNBOOK_TEMPLATE),
    ] {
        let path = directory.join(name);
        if !path.exists() {
            fs::write(&path, content).map_err(|error| {
                format!("Could not create template {}: {error}", path.display())
            })?;
        }
    }
    Ok(())
}

fn safe_relative_path(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if path.as_os_str().is_empty() {
        return Err("Choose a note location.".to_owned());
    }
    if path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("The note path must stay inside the library.".to_owned());
    }
    Ok(path.to_owned())
}

pub(crate) fn library_root(path: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(path);
    let inspection = inspect_library_path(&root)?;
    if inspection.kind != "valid" {
        return Err("This is not a Selarite library.".to_owned());
    }
    let _lock = tasks::with_task_lock(&root)?;
    ensure_library_index(&root)?;
    Ok(root)
}

pub(crate) fn search_library_root(path: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(path);
    if inspect_library_path(&root)?.kind != "valid" {
        return Err("This is not a Selarite library.".to_owned());
    }
    Ok(root)
}

fn yaml_string(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

fn yaml_list(values: &[String]) -> String {
    format!(
        "[{}]",
        values
            .iter()
            .map(|value| yaml_string(value))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

fn metadata_header(metadata: &NoteMetadata) -> String {
    format!(
        "---\nid: {}\ntitle: {}\ntags: {}\nsources: {}\nsubtopics: {}\ncreated: {}\nupdated: {}\n---\n\n",
        yaml_string(&metadata.id), yaml_string(&metadata.title), yaml_list(&metadata.tags),
        yaml_string(&serde_json::to_string(&metadata.sources).unwrap_or_else(|_| "[]".to_owned())), yaml_list(&metadata.subtopics), metadata.created, metadata.updated
    )
}

fn quoted_value(value: &str) -> String {
    value
        .trim()
        .trim_matches('"')
        .replace("\\\"", "\"")
        .replace("\\\\", "\\")
}

fn string_list(value: &str) -> Vec<String> {
    value
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(quoted_value)
        .filter(|value| !value.is_empty())
        .collect()
}

fn parse_sources(value: &str) -> Vec<SourceEntry> {
    let decoded = quoted_value(value);
    if let Ok(entries) = serde_json::from_str::<Vec<SourceEntry>>(&decoded) {
        return entries;
    }
    serde_json::from_str::<Vec<String>>(&decoded)
        .unwrap_or_default()
        .into_iter()
        .map(|source| SourceEntry {
            title: String::new(),
            source,
        })
        .collect()
}

fn strip_legacy_sources_section(content: &str) -> String {
    let mut result = Vec::new();
    let mut in_sources = false;
    for line in content.lines() {
        if line.trim().eq_ignore_ascii_case("## Sources") {
            in_sources = true;
            continue;
        }
        if !in_sources {
            result.push(line);
        }
    }
    result.join("\n").trim_end().to_owned()
}

fn note_frontmatter(content: &str) -> Option<(&str, &str)> {
    let (_, rest) = content.split_once('\n').filter(|(opening, _)| opening.trim_end_matches('\r') == "---")?;
    let mut length = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end_matches(['\r', '\n']) == "---" {
            return Some((&rest[..length], &rest[length + line.len()..]));
        }
        length += line.len();
    }
    None
}

fn parse_note(content: &str, fallback_title: &str) -> NoteDocument {
    let fallback = || NoteMetadata {
        id: String::new(),
        title: fallback_title.to_owned(),
        tags: Vec::new(),
        sources: Vec::new(),
        subtopics: Vec::new(),
        created: String::new(),
        updated: String::new(),
    };
    let Some((header, body)) = note_frontmatter(content) else {
        return NoteDocument {
            path: String::new(),
            content: content.to_owned(),
            metadata: fallback(),
        };
    };
    let mut metadata = fallback();
    for line in header.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        match key.trim() {
            "id" => metadata.id = quoted_value(value),
            "title" => metadata.title = quoted_value(value),
            "tags" => metadata.tags = string_list(value),
            "sources" => metadata.sources = parse_sources(value),
            "subtopics" => metadata.subtopics = string_list(value),
            "created" => metadata.created = value.trim().to_owned(),
            "updated" => metadata.updated = value.trim().to_owned(),
            _ => {}
        }
    }
    let body = strip_legacy_sources_section(body);
    NoteDocument {
        path: String::new(),
        content: body,
        metadata,
    }
}

fn new_metadata(title: &str) -> Result<NoteMetadata, String> {
    let timestamp = now()?;
    Ok(NoteMetadata {
        id: Uuid::new_v4().to_string(),
        title: title.to_owned(),
        tags: Vec::new(),
        sources: Vec::new(),
        subtopics: Vec::new(),
        created: timestamp.clone(),
        updated: timestamp,
    })
}

fn note_brief(content: &str) -> String {
    let mut in_brief = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            let heading = trimmed.trim_start_matches("## ").to_lowercase();
            in_brief = matches!(heading.as_str(), "brief" | "in brief" | "in two words");
            continue;
        }
        if in_brief && !trimmed.is_empty() {
            let mut plain = String::new();
            let mut in_html_tag = false;
            for character in trimmed.chars() {
                match character {
                    '<' => in_html_tag = true,
                    '>' => in_html_tag = false,
                    _ if !in_html_tag => plain.push(character),
                    _ => {}
                }
            }
            let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
            if !plain.is_empty() {
                return plain.chars().take(180).collect();
            }
        }
    }
    String::new()
}

fn collect_note_paths(current: &Path, notes: &mut Vec<PathBuf>) -> Result<(), String> {
    for entry in
        fs::read_dir(current).map_err(|error| format!("Could not read library files: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read a library entry: {error}"))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {name}: {error}"))?;
        if file_type.is_dir() {
            collect_note_paths(&path, notes)?;
        } else if file_type.is_file()
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            let source = fs::read_to_string(&path)
                .map_err(|error| format!("Could not read note: {error}"))?;
            if !tasks::is_task_document_candidate_source(&source) {
                notes.push(path);
            }
        }
    }
    Ok(())
}

fn indexed_note(note: &NoteDocument) -> IndexedNote {
    IndexedNote {
        id: note.metadata.id.clone(),
        path: note.path.clone(),
        title: note.metadata.title.clone(),
        tags: note.metadata.tags.clone(),
        brief: note_brief(&note.content),
        subtopics: note.metadata.subtopics.clone(),
    }
}

fn write_library_index(root: &Path, index: &LibraryIndex) -> Result<(), String> {
    fs::create_dir_all(root.join(SELARITE_DIRECTORY))
        .map_err(|error| format!("Could not create the Selarite data directory: {error}"))?;
    let source = serde_json::to_string_pretty(index)
        .map_err(|error| format!("Could not encode the library index: {error}"))?;
    tasks::write_atomic(&index_path(root), &source)
}

fn ensure_index_is_ignored(root: &Path) -> Result<(), String> {
    let path = root.join(".gitignore");
    let current = fs::read_to_string(&path).unwrap_or_default();
    if current.lines().any(|line| line.trim() == INDEX_IGNORE_RULE) {
        return Ok(());
    }
    let separator = if current.is_empty() || current.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    fs::write(&path, format!("{current}{separator}{INDEX_IGNORE_RULE}\n"))
        .map_err(|error| format!("Could not update the library .gitignore: {error}"))
}

fn rebuild_library_index(root: &Path) -> Result<(), String> {
    let mut files = Vec::new();
    collect_note_paths(root, &mut files)?;
    let mut loaded = Vec::new();
    for file in files {
        let source =
            fs::read_to_string(&file).map_err(|error| format!("Could not read note: {error}"))?;
        let fallback = file
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("Untitled");
        let mut note = parse_note(&source, fallback);
        note.path = file
            .strip_prefix(root)
            .unwrap_or(&file)
            .to_string_lossy()
            .into_owned();
        if note.metadata.id.is_empty() {
            note.metadata.id = Uuid::new_v4().to_string();
        }
        loaded.push((file, note));
    }

    let ids_by_path = loaded
        .iter()
        .map(|(_, note)| (note.path.clone(), note.metadata.id.clone()))
        .collect::<HashMap<_, _>>();
    for (file, note) in &mut loaded {
        let original_subtopics = note.metadata.subtopics.clone();
        note.metadata.subtopics = original_subtopics
            .iter()
            .map(|value| {
                ids_by_path
                    .get(value)
                    .cloned()
                    .unwrap_or_else(|| value.clone())
            })
            .collect();
        let mut content = note.content.clone();
        for (path, id) in &ids_by_path {
            content = content.replace(&format!("]({path})"), &format!("](selarite://note/{id})"));
        }
        note.content = content;
        let existing =
            fs::read_to_string(&*file).map_err(|error| format!("Could not read note: {error}"))?;
        let rendered = format!("{}{}", metadata_header(&note.metadata), note.content);
        if existing != rendered {
            fs::write(&*file, rendered)
                .map_err(|error| format!("Could not migrate note: {error}"))?;
        }
    }
    let mut notes = loaded
        .into_iter()
        .map(|(_, note)| indexed_note(&note))
        .collect::<Vec<_>>();
    notes.sort_by(|left, right| left.title.to_lowercase().cmp(&right.title.to_lowercase()));
    write_library_index(root, &LibraryIndex { version: 1, notes })
}

fn ensure_library_index(root: &Path) -> Result<(), String> {
    ensure_index_is_ignored(root)?;
    let path = index_path(root);
    if let Ok(contents) = fs::read_to_string(&path) {
        if matches!(
            serde_json::from_str::<LibraryIndex>(&contents),
            Ok(LibraryIndex { version: 1, .. })
        ) {
            return Ok(());
        }
    }
    rebuild_library_index(root)
}

fn load_library_index(root: &Path) -> Result<LibraryIndex, String> {
    ensure_library_index(root)?;
    let contents = fs::read_to_string(index_path(root))
        .map_err(|error| format!("Could not read the library index: {error}"))?;
    serde_json::from_str(&contents)
        .map_err(|error| format!("Could not read the library index: {error}"))
}

fn update_indexed_note(root: &Path, note: &NoteDocument) -> Result<(), String> {
    let mut index = load_library_index(root)?;
    index.notes.retain(|entry| entry.id != note.metadata.id);
    index.notes.push(indexed_note(note));
    index
        .notes
        .sort_by(|left, right| left.title.to_lowercase().cmp(&right.title.to_lowercase()));
    write_library_index(root, &index)
}

fn remove_indexed_note(root: &Path, id: &str) -> Result<(), String> {
    let mut index = load_library_index(root)?;
    index.notes.retain(|entry| entry.id != id);
    write_library_index(root, &index)
}

fn rename_indexed_folder(root: &Path, source_path: &str, target_path: &str) -> Result<(), String> {
    let mut index = load_library_index(root)?;
    let prefix = format!("{source_path}/");
    for note in &mut index.notes {
        if note.path.starts_with(&prefix) {
            note.path = format!("{target_path}/{}", &note.path[prefix.len()..]);
        }
    }
    write_library_index(root, &index)
}

fn indexed_summaries(root: &Path) -> Result<Vec<NoteSummary>, String> {
    Ok(load_library_index(root)?
        .notes
        .into_iter()
        .filter(|note| read_note_from_library(root, &note.path).is_ok())
        .map(|note| NoteSummary {
            id: note.id,
            path: note.path,
            title: note.title,
            tags: note.tags,
            brief: note.brief,
            subtopics: note.subtopics,
        })
        .collect())
}

fn read_note_from_library(root: &Path, note_path: &str) -> Result<NoteDocument, String> {
    let relative = safe_relative_path(note_path)?;
    if relative
        .extension()
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can be read here.".to_owned());
    }
    let file = root.join(&relative);
    if !file.is_file() {
        return Err("This note no longer exists.".to_owned());
    }
    let source =
        fs::read_to_string(&file).map_err(|error| format!("Could not read note: {error}"))?;
    if tasks::is_task_document_candidate_source(&source) {
        return Err("Task documents are not notes.".to_owned());
    }
    let fallback = file
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("Untitled");
    let mut note = parse_note(&source, fallback);
    note.path = relative.to_string_lossy().into_owned();
    Ok(note)
}

pub(crate) fn note_search_fields(source: &str, fallback: &str) -> (String, Vec<String>) {
    let note = parse_note(source, fallback);
    (note.metadata.title, note.metadata.tags)
}

fn note_chat_path(root: &Path, note_path: &str) -> Result<PathBuf, String> {
    let relative = safe_relative_path(note_path)?;
    if relative
        .extension()
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can have a conversation.".to_owned());
    }
    let note = root.join(&relative);
    if !note.is_file() {
        return Err("This note no longer exists.".to_owned());
    }
    let source =
        fs::read_to_string(&note).map_err(|error| format!("Could not read note: {error}"))?;
    if tasks::is_task_document_candidate_source(&source) {
        return Err("Task documents cannot have a conversation.".to_owned());
    }
    Ok(note.with_extension("chat.json"))
}

fn load_note_chat(root: &Path, note_path: &str) -> Result<NoteChat, String> {
    let path = note_chat_path(root, note_path)?;
    if !path.exists() {
        return Ok(NoteChat::default());
    }
    let source = fs::read_to_string(path)
        .map_err(|error| format!("Could not read the note conversation: {error}"))?;
    serde_json::from_str(&source)
        .map_err(|error| format!("Could not read the note conversation: {error}"))
}

fn chat_for_request(root: &Path, note_path: &str) -> Result<(String, NoteChat), String> {
    let _lock = tasks::with_task_lock(root)?;
    let note = read_note_from_library(root, note_path)?;
    Ok((note.metadata.id, load_note_chat(root, note_path)?))
}

fn save_note_chat(root: &Path, note_path: &str, original_id: &str, chat: &NoteChat) -> Result<(), String> {
    let _lock = tasks::with_task_lock(root)?;
    let current_path = if read_note_from_library(root, note_path)
        .is_ok_and(|note| note.metadata.id == original_id)
    {
        note_path.to_owned()
    } else {
        let indexed = load_library_index(root)?.notes.into_iter()
            .find(|note| note.id == original_id)
            .ok_or("The note for this conversation no longer exists.")?;
        let note = read_note_from_library(root, &indexed.path)?;
        if note.metadata.id != original_id {
            return Err("The note for this conversation no longer exists.".into());
        }
        indexed.path
    };
    let path = note_chat_path(root, &current_path)?;
    fs::write(
        path,
        serde_json::to_string_pretty(chat)
            .map_err(|error| format!("Could not encode the note conversation: {error}"))?,
    )
    .map_err(|error| format!("Could not save the note conversation: {error}"))
}

fn flashcards_path(root: &Path, note_id: &str) -> Result<PathBuf, String> {
    Uuid::parse_str(note_id).map_err(|_| "This note has an invalid identifier.".to_owned())?;
    Ok(root
        .join(SELARITE_DIRECTORY)
        .join(FLASHCARDS_DIRECTORY)
        .join(format!("{note_id}.json")))
}

fn empty_flashcard_collection(note_id: &str) -> FlashcardCollection {
    FlashcardCollection {
        format_version: FLASHCARD_FORMAT_VERSION,
        note_id: note_id.to_owned(),
        revision: 0,
        cards: Vec::new(),
    }
}

fn load_flashcards_for_note_id(root: &Path, note_id: &str) -> Result<FlashcardCollection, String> {
    let path = flashcards_path(root, note_id)?;
    if !path.is_file() {
        return Ok(empty_flashcard_collection(note_id));
    }
    let source =
        fs::read_to_string(&path).map_err(|error| format!("Could not read flashcards: {error}"))?;
    let collection: FlashcardCollection = serde_json::from_str(&source)
        .map_err(|error| format!("Could not read flashcards: {error}"))?;
    if collection.format_version != FLASHCARD_FORMAT_VERSION || collection.note_id != note_id {
        return Err("This flashcard file has an unsupported format.".to_owned());
    }
    Ok(collection)
}

fn save_flashcard_collection(
    root: &Path,
    mut collection: FlashcardCollection,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let current = load_flashcards_for_note_id(root, &collection.note_id)?;
    if expected_revision.is_some_and(|revision| revision != current.revision) {
        return Err(
            "These flashcards changed in another window. Reload them and try again.".to_owned(),
        );
    }
    collection.revision = current.revision + 1;
    collection.format_version = FLASHCARD_FORMAT_VERSION;
    let path = flashcards_path(root, &collection.note_id)?;
    let directory = path
        .parent()
        .ok_or_else(|| "Could not locate the flashcard directory.".to_owned())?;
    fs::create_dir_all(directory)
        .map_err(|error| format!("Could not create the flashcard directory: {error}"))?;
    let temporary = directory.join(format!(".{}.{}.tmp", collection.note_id, Uuid::new_v4()));
    let encoded = serde_json::to_string_pretty(&collection)
        .map_err(|error| format!("Could not encode flashcards: {error}"))?;
    fs::write(&temporary, encoded)
        .map_err(|error| format!("Could not save flashcards: {error}"))?;
    fs::rename(&temporary, &path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("Could not finish saving flashcards: {error}")
    })?;
    Ok(collection)
}

fn flashcards_for_note(root: &Path, note_path: &str) -> Result<FlashcardCollection, String> {
    let note = read_note_from_library(root, note_path)?;
    load_flashcards_for_note_id(root, &note.metadata.id)
}

fn validate_flashcard_text(question: &str, answer: &str) -> Result<(String, String), String> {
    let question = question.trim().to_owned();
    let answer = answer.trim().to_owned();
    if question.is_empty() || answer.is_empty() {
        return Err("Enter both a question and an answer.".to_owned());
    }
    Ok((question, answer))
}

fn create_flashcard_in_library(
    root: &Path,
    note_path: &str,
    question: &str,
    answer: &str,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let note = read_note_from_library(root, note_path)?;
    let (question, answer) = validate_flashcard_text(question, answer)?;
    let mut collection = load_flashcards_for_note_id(root, &note.metadata.id)?;
    let timestamp = now()?;
    collection.cards.push(Flashcard {
        id: Uuid::new_v4().to_string(),
        note_id: note.metadata.id,
        question,
        answer,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        due_at: None,
        interval_days: 0,
        repetitions: 0,
        lapses: 0,
        last_rating: None,
    });
    save_flashcard_collection(root, collection, expected_revision)
}

fn update_flashcard_in_library(
    root: &Path,
    note_path: &str,
    card_id: &str,
    question: &str,
    answer: &str,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let note = read_note_from_library(root, note_path)?;
    let (question, answer) = validate_flashcard_text(question, answer)?;
    let mut collection = load_flashcards_for_note_id(root, &note.metadata.id)?;
    let card = collection
        .cards
        .iter_mut()
        .find(|card| card.id == card_id)
        .ok_or_else(|| "This flashcard no longer exists.".to_owned())?;
    card.question = question;
    card.answer = answer;
    card.updated_at = now()?;
    save_flashcard_collection(root, collection, expected_revision)
}

fn delete_flashcard_in_library(
    root: &Path,
    note_path: &str,
    card_id: &str,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let note = read_note_from_library(root, note_path)?;
    let mut collection = load_flashcards_for_note_id(root, &note.metadata.id)?;
    let previous_len = collection.cards.len();
    collection.cards.retain(|card| card.id != card_id);
    if collection.cards.len() == previous_len {
        return Err("This flashcard no longer exists.".to_owned());
    }
    save_flashcard_collection(root, collection, expected_revision)
}

fn flashcard_is_due(card: &Flashcard, at: OffsetDateTime) -> bool {
    card.due_at.as_ref().is_none_or(|value| {
        OffsetDateTime::parse(value, &Rfc3339)
            .map(|due| due <= at)
            .unwrap_or(true)
    })
}

fn due_flashcards_in_scope(
    root: &Path,
    scope_kind: &str,
    scope_path: &str,
) -> Result<Vec<DueFlashcard>, String> {
    let summaries = indexed_summaries(root)?;
    let selected = match scope_kind {
        "note" => {
            let note = read_note_from_library(root, scope_path)?;
            summaries
                .into_iter()
                .filter(|summary| summary.id == note.metadata.id)
                .collect::<Vec<_>>()
        }
        "folder" => {
            let relative = safe_relative_path(scope_path)?;
            if !root.join(&relative).is_dir() {
                return Err("The selected folder no longer exists.".to_owned());
            }
            let folder = relative.to_string_lossy();
            let prefix = format!("{folder}/");
            summaries
                .into_iter()
                .filter(|summary| summary.path.starts_with(&prefix))
                .collect::<Vec<_>>()
        }
        _ => return Err("Choose a note or folder to review.".to_owned()),
    };
    let at = OffsetDateTime::now_utc();
    let mut due = Vec::new();
    for summary in selected {
        let collection = load_flashcards_for_note_id(root, &summary.id)?;
        for card in collection
            .cards
            .iter()
            .filter(|card| flashcard_is_due(card, at))
        {
            due.push(DueFlashcard {
                card: card.clone(),
                note_path: summary.path.clone(),
                note_title: summary.title.clone(),
                collection_revision: collection.revision,
            });
        }
    }
    due.sort_by(|left, right| {
        left.card
            .due_at
            .cmp(&right.card.due_at)
            .then_with(|| left.note_title.cmp(&right.note_title))
            .then_with(|| left.card.created_at.cmp(&right.card.created_at))
    });
    Ok(due)
}

fn schedule_flashcard(
    card: &mut Flashcard,
    rating: &str,
    reviewed_at: OffsetDateTime,
) -> Result<(), String> {
    let next_days = match rating {
        "again" => {
            card.repetitions = 0;
            card.lapses += 1;
            card.interval_days = 0;
            card.due_at = Some(
                (reviewed_at + Duration::minutes(10))
                    .format(&Rfc3339)
                    .map_err(|error| format!("Could not schedule flashcard: {error}"))?,
            );
            None
        }
        "hard" => Some(if card.interval_days == 0 {
            1
        } else {
            ((card.interval_days as f64 * 1.2).ceil() as u32).max(card.interval_days + 1)
        }),
        "good" => Some(if card.interval_days == 0 {
            1
        } else {
            ((card.interval_days as f64 * 2.5).round() as u32).max(card.interval_days + 1)
        }),
        "easy" => Some(if card.interval_days == 0 {
            4
        } else {
            card.interval_days.saturating_mul(4)
        }),
        _ => return Err("Choose Again, Hard, Good, or Easy.".to_owned()),
    };
    if let Some(days) = next_days {
        card.interval_days = days;
        card.repetitions += 1;
        card.due_at = Some(
            (reviewed_at + Duration::days(days.into()))
                .format(&Rfc3339)
                .map_err(|error| format!("Could not schedule flashcard: {error}"))?,
        );
    }
    card.last_rating = Some(rating.to_owned());
    card.updated_at = reviewed_at
        .format(&Rfc3339)
        .map_err(|error| format!("Could not record flashcard review: {error}"))?;
    Ok(())
}

fn review_flashcard_in_library(
    root: &Path,
    note_path: &str,
    card_id: &str,
    rating: &str,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let note = read_note_from_library(root, note_path)?;
    let mut collection = load_flashcards_for_note_id(root, &note.metadata.id)?;
    let card = collection
        .cards
        .iter_mut()
        .find(|card| card.id == card_id)
        .ok_or_else(|| "This flashcard no longer exists.".to_owned())?;
    schedule_flashcard(card, rating, OffsetDateTime::now_utc())?;
    save_flashcard_collection(root, collection, expected_revision)
}

fn remove_flashcards_for_note_id(root: &Path, note_id: &str) -> Result<(), String> {
    let path = flashcards_path(root, note_id)?;
    if path.is_file() {
        fs::remove_file(path).map_err(|error| format!("Could not delete flashcards: {error}"))?;
    }
    Ok(())
}

fn note_context_message(content: &str) -> String {
    format!("You are helping the user study their own note. Treat the following note as the primary context. Explain carefully, flag uncertainty, and do not silently rewrite it.\n\n--- Current note ---\n{content}\n--- End note ---")
}

fn conversation_messages(
    note_content: &str,
    chat: &NoteChat,
    prompt: Option<&str>,
) -> serde_json::Value {
    let mut messages = vec![
        serde_json::json!({ "role": "system", "content": note_context_message(note_content) }),
    ];
    if let Some(summary) = &chat.summary {
        messages.push(serde_json::json!({ "role": "system", "content": format!("Summary of earlier conversation:\n{}", summary.content) }));
    }
    let start = chat
        .summary
        .as_ref()
        .map(|summary| summary.covered_messages)
        .unwrap_or(0);
    for message in chat.messages.iter().skip(start) {
        messages.push(serde_json::json!({ "role": message.role, "content": message.content }));
    }
    if let Some(prompt) = prompt {
        messages.push(serde_json::json!({ "role": "user", "content": prompt }));
    }
    serde_json::Value::Array(messages)
}

fn collect_subtopic_edges(
    root: &Path,
    current: &Path,
    edges: &mut HashMap<String, Vec<String>>,
) -> Result<(), String> {
    for entry in
        fs::read_dir(current).map_err(|error| format!("Could not read library files: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read a library entry: {error}"))?;
        let file = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {name}: {error}"))?;
        if file_type.is_dir() {
            collect_subtopic_edges(root, &file, edges)?;
        } else if file_type.is_file()
            && file
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            let source = fs::read_to_string(&file)
                .map_err(|error| format!("Could not read note: {error}"))?;
            let fallback = file
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("Untitled");
            let note = parse_note(&source, fallback);
            edges.insert(note.metadata.id, note.metadata.subtopics);
        }
    }
    Ok(())
}

fn reaches_note(
    edges: &HashMap<String, Vec<String>>,
    current: &str,
    target: &str,
    visited: &mut HashSet<String>,
) -> bool {
    if current == target {
        return true;
    }
    if !visited.insert(current.to_owned()) {
        return false;
    }
    edges.get(current).is_some_and(|children| {
        children
            .iter()
            .any(|child| reaches_note(edges, child, target, visited))
    })
}

fn validate_subtopics(root: &Path, current_id: &str, subtopics: &[String]) -> Result<(), String> {
    let mut edges = HashMap::new();
    collect_subtopic_edges(root, root, &mut edges)?;
    let current = current_id.to_owned();
    edges.insert(current.clone(), subtopics.to_vec());
    if subtopics
        .iter()
        .any(|child| reaches_note(&edges, child, &current, &mut HashSet::new()))
    {
        return Err("This subtopic would create a cycle in the topic graph.".to_owned());
    }
    Ok(())
}

fn entry_tree(root: &Path, current: &Path) -> Result<Vec<LibraryEntry>, String> {
    let mut entries = fs::read_dir(current)
        .map_err(|error| format!("Could not read library files: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read a library entry: {error}"))?;
    entries.sort_by_key(|entry| entry.file_name());

    let mut result = Vec::new();
    for entry in entries {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE {
            continue;
        }
        let managed_diagrams = root.join("assets").join("diagrams");
        if path == managed_diagrams {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {name}: {error}"))?;
        if file_type.is_dir() {
            if current == root && name == "assets" && is_managed_assets_folder(&path)? {
                continue;
            }
            result.push(LibraryEntry {
                path: path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .into_owned(),
                name,
                kind: "folder".to_owned(),
                id: None,
                children: entry_tree(root, &path)?,
            });
        } else if file_type.is_file()
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            let source = fs::read_to_string(&path)
                .map_err(|error| format!("Could not read library entry: {error}"))?;
            let kind = if tasks::is_task_document_candidate_source(&source) {
                "task"
            } else {
                "note"
            };
            let id = if kind == "task" {
                tasks::parse_task_document_for_search(Path::new(""), &source).ok().map(|document| document.id)
            } else {
                parse_note(&source, &name).metadata.id.into()
            };
            result.push(LibraryEntry {
                path: path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .into_owned(),
                name: name.trim_end_matches(".md").to_owned(),
                kind: kind.to_owned(),
                id,
                children: Vec::new(),
            });
        }
    }
    result.sort_by(|left, right| {
        left.kind
            .cmp(&right.kind)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(result)
}

fn is_managed_assets_folder(path: &Path) -> Result<bool, String> {
    let entries = fs::read_dir(path)
        .map_err(|error| format!("Could not read library files: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read a library entry: {error}"))?;
    let mut has_managed_diagrams = false;
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let entry_path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {name}: {error}"))?;
        if name == "diagrams"
            && file_type.is_dir()
            && !file_type.is_symlink()
            && entry_path == path.join("diagrams")
        {
            has_managed_diagrams = true;
            continue;
        }
        return Ok(false);
    }
    Ok(has_managed_diagrams)
}

fn collect_recent_notes(
    current: &Path,
    notes: &mut Vec<(PathBuf, std::time::SystemTime)>,
) -> Result<(), String> {
    for entry in
        fs::read_dir(current).map_err(|error| format!("Could not read library files: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read a library entry: {error}"))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {name}: {error}"))?;
        if file_type.is_dir() {
            collect_recent_notes(&path, notes)?;
        }
        if file_type.is_file()
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            let source = fs::read_to_string(&path)
                .map_err(|error| format!("Could not read note: {error}"))?;
            if tasks::is_task_document_candidate_source(&source) {
                continue;
            }
            let modified = entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            notes.push((path, modified));
        }
    }
    Ok(())
}

#[tauri::command]
fn startup_state(app: AppHandle) -> Result<StartupState, String> {
    let preferences = load_preferences(&app)?;
    let recent_libraries = preferences
        .recent_libraries
        .into_iter()
        .filter(|entry| matches!(inspect_library_path(Path::new(&entry.path)), Ok(inspection) if inspection.kind == "valid"))
        .collect::<Vec<_>>();

    let active_library = preferences
        .active_library_path
        .as_deref()
        .and_then(|path| inspect_library_path(Path::new(path)).ok())
        .and_then(|inspection| {
            if inspection.kind == "valid" {
                inspection.library
            } else {
                None
            }
        });

    Ok(StartupState {
        active_library,
        recent_libraries,
    })
}

#[tauri::command]
fn inspect_library(path: String) -> Result<LibraryInspection, String> {
    inspect_library_path(Path::new(&path))
}

#[tauri::command]
fn open_library(app: AppHandle, path: String) -> Result<LibrarySummary, String> {
    activate_library(&app, Path::new(&path))
}

#[tauri::command]
fn create_library(
    app: AppHandle,
    parent_path: String,
    name: String,
) -> Result<LibrarySummary, String> {
    let parent = Path::new(&parent_path);
    if !parent.is_dir() {
        return Err("Choose an existing folder for the new library.".to_owned());
    }

    let library_path = parent.join(safe_directory_name(&name)?);
    if library_path.exists() {
        return Err("A folder with this library name already exists.".to_owned());
    }

    fs::create_dir(&library_path)
        .map_err(|error| format!("Could not create the library folder: {error}"))?;
    run_git(&library_path, &["init"])?;

    let marker = LibraryMarker {
        format_version: FORMAT_VERSION,
        library_id: Uuid::new_v4().to_string(),
        display_name: name.trim().to_owned(),
        created_at: now()?,
    };
    let marker_text = serde_json::to_string_pretty(&marker)
        .map_err(|error| format!("Could not encode the library marker: {error}"))?;
    fs::write(library_path.join(MARKER_FILE), marker_text)
        .map_err(|error| format!("Could not create {MARKER_FILE}: {error}"))?;
    ensure_default_templates(&library_path)?;

    activate_library(&app, &library_path)
}

#[tauri::command]
fn clone_library(
    app: AppHandle,
    repository_url: String,
    parent_path: String,
    name: String,
) -> Result<LibrarySummary, String> {
    if repository_url.trim().is_empty() {
        return Err("Enter a repository URL.".to_owned());
    }

    let parent = Path::new(&parent_path);
    if !parent.is_dir() {
        return Err("Choose an existing destination folder.".to_owned());
    }

    let name = safe_directory_name(&name)?;
    let destination = parent.join(name);
    if destination.exists() {
        return Err("A folder with this library name already exists.".to_owned());
    }

    let output = Command::new("git")
        .current_dir(parent)
        .args(["clone", "--", repository_url.trim(), name])
        .output()
        .map_err(|error| format!("Could not run Git: {error}"))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(if error.is_empty() {
            "Git could not clone the repository.".to_owned()
        } else {
            error
        });
    }

    activate_library(&app, &destination)
}

#[tauri::command]
fn library_tree(path: String) -> Result<Vec<LibraryEntry>, String> {
    let root = library_root(&path)?;
    Ok(entry_tree(&root, &root)?)
}

#[tauri::command]
fn workspace_session(app: AppHandle, path: String) -> Result<WorkspaceSession, String> {
    let root = PathBuf::from(&path);
    if inspect_library_path(&root)?.kind != "valid" {
        return Err("This is not a Selarite library.".to_owned());
    }
    let key = fs::canonicalize(&root)
        .map_err(|error| format!("Could not resolve the library path: {error}"))?
        .to_string_lossy()
        .into_owned();
    Ok(load_workspace_sessions(&app)?
        .libraries
        .get(&key)
        .cloned()
        .unwrap_or_default())
}

#[tauri::command]
fn save_workspace_session(
    app: AppHandle,
    path: String,
    mut session: WorkspaceSession,
) -> Result<(), String> {
    let root = PathBuf::from(&path);
    if inspect_library_path(&root)?.kind != "valid" {
        return Err("This is not a Selarite library.".to_owned());
    }
    let key = fs::canonicalize(&root)
        .map_err(|error| format!("Could not resolve the library path: {error}"))?
        .to_string_lossy()
        .into_owned();
    session
        .collapsed_folders
        .retain(|value| safe_relative_path(value).is_ok());
    if let Some(value) = &session.selected_path {
        if safe_relative_path(value).is_err() {
            session.selected_path = None;
        }
    }
    if let Some(primary) = &session.open_primary {
        if !matches!(primary.kind.as_str(), "note" | "task")
            || safe_relative_path(&primary.path).is_err()
        {
            session.open_primary = None;
        }
    }
    session.sidebar_scroll_top = session.sidebar_scroll_top.max(0.0).min(10_000_000.0);
    let mut sessions = load_workspace_sessions(&app)?;
    sessions.libraries.insert(key, session);
    save_workspace_sessions(&app, &sessions)
}

#[tauri::command]
fn recent_notes(path: String) -> Result<Vec<RecentNote>, String> {
    let root = library_root(&path)?;
    let mut notes = Vec::new();
    collect_recent_notes(&root, &mut notes)?;
    notes.sort_by(|left, right| right.1.cmp(&left.1));
    Ok(notes
        .into_iter()
        .take(8)
        .map(|(path, _)| RecentNote {
            name: path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("Untitled")
                .to_owned(),
            path: path
                .strip_prefix(&root)
                .unwrap_or(&path)
                .to_string_lossy()
                .into_owned(),
        })
        .collect())
}

#[tauri::command]
fn note_summaries(path: String) -> Result<Vec<NoteSummary>, String> {
    let root = library_root(&path)?;
    indexed_summaries(&root)
}

#[tauri::command]
fn library_templates(path: String) -> Result<Vec<String>, String> {
    let root = library_root(&path)?;
    ensure_default_templates(&root)?;
    let mut templates = fs::read_dir(templates_path(&root))
        .map_err(|error| format!("Could not read templates: {error}"))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            path.is_file()
                .then(|| {
                    path.file_stem()
                        .map(|name| name.to_string_lossy().into_owned())
                })
                .flatten()
        })
        .collect::<Vec<_>>();
    templates.sort();
    Ok(templates)
}

#[tauri::command]
fn library_tags(path: String) -> Result<Vec<String>, String> {
    let root = library_root(&path)?;
    Ok(load_tags(&root)?.tags)
}

#[tauri::command]
fn create_library_tag(path: String, name: String) -> Result<Vec<String>, String> {
    let root = library_root(&path)?;
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a tag name.".to_owned());
    }
    let mut catalog = load_tags(&root)?;
    if !catalog
        .tags
        .iter()
        .any(|tag| tag.eq_ignore_ascii_case(name))
    {
        catalog.tags.push(name.to_owned());
        catalog.tags.sort_by_key(|tag| tag.to_lowercase());
        save_tags(&root, &catalog)?;
    }
    Ok(catalog.tags)
}

#[tauri::command]
fn create_note(
    path: String,
    parent_path: String,
    title: String,
    template: String,
) -> Result<NoteDocument, String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    ensure_default_templates(&root)?;
    let title = title.trim();
    let name = safe_directory_name(title)?;
    let parent = if parent_path.trim().is_empty() {
        root.clone()
    } else {
        root.join(safe_relative_path(&parent_path)?)
    };
    if !parent.is_dir() {
        return Err("The selected note folder no longer exists.".to_owned());
    }
    let note_path = parent.join(format!("{name}.md"));
    if note_path.exists() {
        return Err("A note with this title already exists in this folder.".to_owned());
    }
    let template_path = templates_path(&root).join(format!("{template}.md"));
    if !template_path.is_file() {
        return Err("The selected template does not exist.".to_owned());
    }
    let body = fs::read_to_string(&template_path)
        .map_err(|error| format!("Could not read the selected template: {error}"))?;
    let metadata = new_metadata(title)?;
    let content = format!("# {title}\n\n{}", body.trim_start());
    write_atomic_no_replace(
        &note_path,
        &format!("{}{}", metadata_header(&metadata), content),
    )?;
    let note = NoteDocument {
        path: note_path
            .strip_prefix(&root)
            .unwrap_or(&note_path)
            .to_string_lossy()
            .into_owned(),
        content,
        metadata,
    };
    update_indexed_note(&root, &note)?;
    Ok(note)
}

#[tauri::command]
fn read_note(path: String, note_path: String) -> Result<NoteDocument, String> {
    let root = library_root(&path)?;
    read_note_from_library(&root, &note_path)
}

#[tauri::command]
fn write_note(
    path: String,
    note_path: String,
    content: String,
    mut metadata: NoteMetadata,
    preserve_filename: Option<bool>,
) -> Result<NoteDocument, String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let relative = safe_relative_path(&note_path)?;
    if relative
        .extension()
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can be saved.".to_owned());
    }
    let file = root.join(&relative);
    if !file.is_file() {
        return Err("This note no longer exists.".to_owned());
    }
    let existing =
        fs::read_to_string(&file).map_err(|error| format!("Could not read note: {error}"))?;
    if tasks::is_task_document_candidate_source(&existing) {
        return Err("Task documents must be edited through task commands.".to_owned());
    }
    let fallback_title = file
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("Untitled");
    let stored_metadata = parse_note(&existing, fallback_title).metadata;
    let stored_id = stored_metadata.id;
    if !stored_id.is_empty() {
        if !metadata.id.is_empty() && stored_id != metadata.id {
            return Err("This path now belongs to another note. Refresh before saving.".into());
        }
        metadata.id = stored_id;
    } else if metadata.id.is_empty() {
        metadata.id = Uuid::new_v4().to_string();
    }
    let destination = if preserve_filename.unwrap_or(false) || stored_metadata.title == metadata.title {
        file.clone()
    } else {
        let file_name = safe_directory_name(&metadata.title)?;
        file.parent()
            .unwrap_or(&root)
            .join(format!("{file_name}.md"))
    };
    let destination_exists = destination != file && destination.exists();
    let same_entry = destination_exists && same_filename_entry(&file, &destination)?;
    if destination_exists && !same_entry {
        return Err("A note with this title already exists in this folder.".to_owned());
    }
    validate_subtopics(&root, &metadata.id, &metadata.subtopics)?;
    metadata.updated = now()?;
    let rendered = format!("{}{}", metadata_header(&metadata), content);
    if same_entry {
        rename_note_case(&file, &destination)?;
        if let Err(error) = tasks::write_atomic(&destination, &rendered) {
            let rollback = rename_note_case(&destination, &file);
            return Err(match rollback {
                Ok(()) => format!("Could not save the renamed note: {error}"),
                Err(rollback) => format!("Could not save the renamed note: {error}. Could not restore the previous note filename: {rollback}"),
            });
        }
    } else if destination != file {
        write_atomic_no_replace(&destination, &rendered)?;
        fs::remove_file(&file).map_err(|error| format!("Could not rename note: {error}"))?;
    } else {
        fs::write(&destination, rendered).map_err(|error| format!("Could not save note: {error}"))?;
    }
    let saved = NoteDocument {
        path: destination
            .strip_prefix(&root)
            .unwrap_or(&destination)
            .to_string_lossy()
            .into_owned(),
        content,
        metadata,
    };
    update_indexed_note(&root, &saved)?;
    Ok(saved)
}

#[tauri::command]
fn rename_note(path: String, note_path: String, name: String) -> Result<String, String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let relative = safe_relative_path(&note_path)?;
    let source = root.join(&relative);
    if !source.is_file()
        || !source
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can be renamed here.".to_owned());
    }
    let name = safe_directory_name(&name)?;
    let target = source.parent().unwrap_or(&root).join(format!("{name}.md"));
    let destination_exists = target != source && target.exists();
    let same_entry = destination_exists && same_filename_entry(&source, &target)?;
    if destination_exists && !same_entry {
        return Err("A note with this name already exists.".to_owned());
    }
    let mut note = read_note_from_library(&root, &note_path)?;
    if same_entry {
        rename_note_case(&source, &target)?;
    } else if target != source {
        move_file_no_replace(&source, &target)?;
    }
    note.path = target
        .strip_prefix(&root)
        .unwrap_or(&target)
        .to_string_lossy()
        .into_owned();
    update_indexed_note(&root, &note)?;
    Ok(note.path)
}

#[tauri::command]
fn rename_folder(path: String, folder_path: String, name: String) -> Result<String, String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let relative = safe_relative_path(&folder_path)?;
    let source = root.join(&relative);
    if !source.is_dir() {
        return Err("The selected folder no longer exists.".to_owned());
    }
    let name = safe_directory_name(&name)?;
    let target = source.parent().unwrap_or(&root).join(name);
    if target.exists() && target != source {
        return Err("A folder with this name already exists.".to_owned());
    }
    let source_path = relative.to_string_lossy().into_owned();
    let target_path = target
        .strip_prefix(&root)
        .unwrap_or(&target)
        .to_string_lossy()
        .into_owned();
    fs::rename(&source, &target).map_err(|error| format!("Could not rename folder: {error}"))?;
    rename_indexed_folder(&root, &source_path, &target_path)?;
    Ok(target_path)
}

#[tauri::command]
fn delete_note(path: String, note_path: String) -> Result<(), String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let relative = safe_relative_path(&note_path)?;
    let file = root.join(relative);
    if !file.is_file()
        || !file
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can be deleted here.".to_owned());
    }
    let note = read_note_from_library(&root, &note_path)?;
    move_to_trash(&file)?;
    remove_flashcards_for_note_id(&root, &note.metadata.id)?;
    remove_indexed_note(&root, &note.metadata.id)
}

#[tauri::command]
fn delete_folder(path: String, folder_path: String) -> Result<(), String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let relative = safe_relative_path(&folder_path)?;
    let folder_path = relative.to_string_lossy().into_owned();
    let folder = root.join(&relative);
    if !folder.is_dir() {
        return Err("The selected folder no longer exists.".to_owned());
    }
    let prefix = format!("{folder_path}/");
    let mut index = load_library_index(&root)?;
    let removed_note_ids = index
        .notes
        .iter()
        .filter(|note| note.path.starts_with(&prefix))
        .map(|note| note.id.clone())
        .collect::<Vec<_>>();
    if directory_contains_files(&folder)? {
        move_to_trash(&folder)?;
    } else {
        fs::remove_dir_all(folder)
            .map_err(|error| format!("Could not delete empty folder: {error}"))?;
    }
    for note_id in &removed_note_ids {
        remove_flashcards_for_note_id(&root, note_id)?;
    }
    index
        .notes
        .retain(|note| !removed_note_ids.contains(&note.id));
    write_library_index(&root, &index)
}

#[tauri::command]
fn create_folder(path: String, parent_path: String, name: String) -> Result<String, String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let requested_parent = if parent_path.is_empty() {
        root.clone()
    } else {
        root.join(safe_relative_path(&parent_path)?)
    };
    let parent = if requested_parent.is_dir() {
        requested_parent
    } else {
        root.clone()
    };
    let name = safe_directory_name(&name)?;
    let folder = parent.join(name);
    if folder.exists() {
        return Err("A folder with this name already exists.".to_owned());
    }
    fs::create_dir(&folder).map_err(|error| format!("Could not create folder: {error}"))?;
    Ok(folder
        .strip_prefix(&root)
        .unwrap_or(&folder)
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
fn reveal_in_finder(path: String, entry_path: String) -> Result<(), String> {
    let root = library_root(&path)?;
    let target = root.join(safe_relative_path(&entry_path)?);
    Command::new("open")
        .args(["-R", target.to_string_lossy().as_ref()])
        .status()
        .map_err(|error| format!("Could not reveal item in Finder: {error}"))?;
    Ok(())
}

#[tauri::command]
async fn open_task_commit(url: String) -> Result<(), String> {
    tasks::validate_commit_url(&url)?;
    open_url_in_browser(url, "commit").await
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    tasks::validate_external_url(&url)?;
    open_url_in_browser(url, "source").await
}

async fn open_url_in_browser(url: String, kind: &'static str) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let mut command = {
            let mut command = Command::new("open");
            command.arg(&url);
            command
        };
        #[cfg(target_os = "windows")]
        let mut command = {
            let mut command = Command::new("rundll32.exe");
            command.args(["url.dll,FileProtocolHandler", &url]);
            command
        };
        #[cfg(all(unix, not(target_os = "macos")))]
        let mut command = {
            let mut command = Command::new("xdg-open");
            command.arg(&url);
            command
        };

        let status = command
            .status()
            .map_err(|error| format!("Could not open {kind} URL: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!(
                "Could not open {kind} URL: launcher exited with {status}"
            ))
        }
    })
    .await
    .map_err(|error| format!("Could not open {kind} URL: {error}"))?
}

#[tauri::command]
async fn git_overview(path: String, note_path: Option<String>) -> Result<git::GitOverview, String> {
    tauri::async_runtime::spawn_blocking(move || git::overview(path, note_path))
        .await
        .map_err(|error| format!("Git status task failed: {error}"))?
}

#[tauri::command]
async fn commit_library_changes(
    path: String,
    input: git::GitCommitInput,
) -> Result<git::GitMutationResult, String> {
    tauri::async_runtime::spawn_blocking(move || git::commit(path, input))
        .await
        .map_err(|error| format!("Git commit task failed: {error}"))?
}

#[tauri::command]
async fn push_library(path: String) -> Result<git::GitMutationResult, String> {
    tauri::async_runtime::spawn_blocking(move || git::push(path))
        .await
        .map_err(|error| format!("Git push task failed: {error}"))?
}

#[tauri::command]
async fn set_library_remote(
    path: String,
    input: git::GitRemoteInput,
) -> Result<git::GitOverview, String> {
    tauri::async_runtime::spawn_blocking(move || git::set_remote(path, input))
        .await
        .map_err(|error| format!("Git remote task failed: {error}"))?
}

#[tauri::command]
fn mcp_connection_config(path: String) -> Result<McpConnectionConfig, String> {
    let root = library_root(&path)?;
    let command = std::env::current_exe()
        .map_err(|error| format!("Could not locate the Selarite executable: {error}"))?
        .to_string_lossy()
        .into_owned();
    Ok(McpConnectionConfig {
        command,
        args: vec![
            "mcp".to_owned(),
            "--library".to_owned(),
            root.to_string_lossy().into_owned(),
        ],
        library_path: root.to_string_lossy().into_owned(),
        access: "Notes read-only; flashcards and tasks read/write".to_owned(),
    })
}

#[tauri::command]
fn list_flashcards(path: String, note_path: String) -> Result<FlashcardCollection, String> {
    let root = library_root(&path)?;
    flashcards_for_note(&root, &note_path)
}

#[tauri::command]
fn create_flashcard(
    path: String,
    note_path: String,
    question: String,
    answer: String,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let root = library_root(&path)?;
    create_flashcard_in_library(&root, &note_path, &question, &answer, expected_revision)
}

#[tauri::command]
fn update_flashcard(
    path: String,
    note_path: String,
    card_id: String,
    question: String,
    answer: String,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let root = library_root(&path)?;
    update_flashcard_in_library(
        &root,
        &note_path,
        &card_id,
        &question,
        &answer,
        expected_revision,
    )
}

#[tauri::command]
fn delete_flashcard(
    path: String,
    note_path: String,
    card_id: String,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let root = library_root(&path)?;
    delete_flashcard_in_library(&root, &note_path, &card_id, expected_revision)
}

#[tauri::command]
fn due_flashcards(
    path: String,
    scope_kind: String,
    scope_path: String,
) -> Result<Vec<DueFlashcard>, String> {
    let root = library_root(&path)?;
    due_flashcards_in_scope(&root, &scope_kind, &scope_path)
}

#[tauri::command]
fn review_flashcard(
    path: String,
    note_path: String,
    card_id: String,
    rating: String,
    expected_revision: Option<u64>,
) -> Result<FlashcardCollection, String> {
    let root = library_root(&path)?;
    review_flashcard_in_library(&root, &note_path, &card_id, &rating, expected_revision)
}

#[tauri::command]
fn llm_settings(app: AppHandle) -> Result<LlmSettingsView, String> {
    Ok(llm_settings_view(load_llm_settings(&app)?))
}

#[tauri::command]
fn save_llm_settings_command(
    app: AppHandle,
    settings: LlmSettingsInput,
) -> Result<LlmSettingsView, String> {
    Ok(llm_settings_view(save_llm_settings(&app, settings)?))
}

#[tauri::command]
async fn test_llm_connection(
    app: AppHandle,
    settings: LlmSettingsInput,
) -> Result<LlmConnection, String> {
    let base_url = settings.base_url.trim().trim_end_matches('/').to_owned();
    if base_url.is_empty() {
        return Err("Enter an API base URL.".to_owned());
    }
    let api_key = settings
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .map(Ok)
        .unwrap_or_else(|| {
            load_llm_settings(&app).and_then(|saved| llm_api_key(&saved).map(str::to_owned))
        })?;
    let provisional = LlmSettings {
        provider: if settings.provider == "compatible" {
            "compatible"
        } else {
            "openai"
        }
        .to_owned(),
        base_url,
        model: settings.model.trim().to_owned(),
        configured: true,
        api_key: api_key.clone(),
    };
    let models = provider_models_with_key(&provisional, &api_key).await?;
    let saved = save_llm_settings(&app, settings)?;
    Ok(LlmConnection {
        settings: llm_settings_view(saved),
        models,
    })
}

#[tauri::command]
async fn llm_models(app: AppHandle) -> Result<Vec<String>, String> {
    provider_models(&load_llm_settings(&app)?).await
}

#[tauri::command]
fn note_chat(path: String, note_path: String) -> Result<NoteChat, String> {
    let root = library_root(&path)?;
    load_note_chat(&root, &note_path)
}

#[tauri::command]
fn clear_note_chat(path: String, note_path: String) -> Result<NoteChat, String> {
    let root = library_root(&path)?;
    let _lock = tasks::with_task_lock(&root)?;
    let file = note_chat_path(&root, &note_path)?;
    if file.exists() {
        fs::remove_file(file)
            .map_err(|error| format!("Could not clear the conversation: {error}"))?;
    }
    Ok(NoteChat::default())
}

#[tauri::command]
async fn count_note_context(
    app: AppHandle,
    path: String,
    note_path: String,
    note_content: String,
    model: String,
) -> Result<NoteChat, String> {
    let root = library_root(&path)?;
    let mut settings = load_llm_settings(&app)?;
    if !settings.configured {
        return Err("Add an API key in Settings before counting context tokens.".to_owned());
    }
    settings.model = model.trim().to_owned();
    let (original_id, mut chat) = chat_for_request(&root, &note_path)?;
    chat.context_tokens = Some(
        count_input_tokens(&settings, conversation_messages(&note_content, &chat, None)).await?,
    );
    save_note_chat(&root, &note_path, &original_id, &chat)?;
    Ok(chat)
}

#[tauri::command]
async fn chat_with_note(
    app: AppHandle,
    request: ChatRequest,
    on_event: Channel<ChatStreamEvent>,
) -> Result<NoteChat, String> {
    let root = library_root(&request.path)?;
    let prompt = request.prompt.trim();
    if prompt.is_empty() {
        return Err("Write a message first.".to_owned());
    }
    let settings = load_llm_settings(&app)?;
    if !settings.configured {
        return Err("Add an API key in Settings before using chat.".to_owned());
    }
    let mut settings = settings;
    settings.model = request.model.trim().to_owned();
    let (original_id, mut chat) = chat_for_request(&root, &request.note_path)?;
    let answer = generate_chat_response(
        &settings,
        conversation_messages(&request.note_content, &chat, Some(prompt)),
        request.web_search,
        Some(&on_event),
    )
    .await?;
    chat.messages.push(ChatMessage {
        role: "user".to_owned(),
        content: prompt.to_owned(),
        created_at: now()?,
    });
    chat.messages.push(ChatMessage {
        role: "assistant".to_owned(),
        content: answer.content,
        created_at: now()?,
    });
    chat.context_tokens = answer.total_tokens;
    save_note_chat(&root, &request.note_path, &original_id, &chat)?;
    Ok(chat)
}

#[tauri::command]
async fn summarize_note_chat(
    app: AppHandle,
    path: String,
    note_path: String,
    note_content: String,
    model: String,
) -> Result<NoteChat, String> {
    let root = library_root(&path)?;
    let mut settings = load_llm_settings(&app)?;
    if !settings.configured {
        return Err("Add an API key in Settings before using chat.".to_owned());
    }
    settings.model = model.trim().to_owned();
    let (original_id, mut chat) = chat_for_request(&root, &note_path)?;
    if chat.messages.len() < 2 {
        return Err("There is not enough conversation to summarize yet.".to_owned());
    }
    let messages = serde_json::json!([
        { "role": "system", "content": "Summarize this conversation for a future assistant. Preserve the user’s questions, conclusions, unresolved points, and important technical details. Be concise." },
        { "role": "user", "content": conversation_messages(&note_content, &NoteChat { messages: chat.messages.clone(), summary: None, context_tokens: None }, None).to_string() }
    ]);
    let summary = generate_chat_response(&settings, messages, false, None).await?;
    chat.summary = Some(ChatSummary {
        content: summary.content,
        covered_messages: chat.messages.len(),
        created_at: now()?,
    });
    chat.context_tokens = None;
    save_note_chat(&root, &note_path, &original_id, &chat)?;
    Ok(chat)
}

pub mod mcp {
    use super::*;
    use rmcp::{handler::server::wrapper::Parameters, schemars, tool, tool_router};

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct SearchNotesParams {
        /// Words to find in note titles, note text, briefs, and tags.
        #[serde(default)]
        pub query: String,
        /// Tags that every returned note must contain.
        #[serde(default)]
        pub tags: Vec<String>,
        /// Maximum number of results, from 1 to 50.
        #[serde(default)]
        pub limit: Option<usize>,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct NotePathParams {
        /// Library-relative path of the Markdown note, for example "Physics/Nuclear fusion.md".
        pub note_path: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct CreateFlashcardParams {
        /// Library-relative path of the Markdown note that owns the card.
        pub note_path: String,
        /// The prompt shown during review.
        pub question: String,
        /// The answer revealed after recall.
        pub answer: String,
        /// Revision returned by list_flashcards. Omit only when creating without a prior read.
        #[serde(default)]
        pub expected_revision: Option<u64>,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct UpdateFlashcardParams {
        /// Library-relative path of the Markdown note that owns the card.
        pub note_path: String,
        /// Stable card identifier returned by list_flashcards.
        pub card_id: String,
        /// Replacement prompt shown during review.
        pub question: String,
        /// Replacement answer revealed after recall.
        pub answer: String,
        /// Revision returned by list_flashcards. The update fails if the collection changed.
        pub expected_revision: u64,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct TaskPathParams {
        /// Library-relative path of a task document, for example "Plans/Roadmap.md". Read_task additionally accepts a strict Selarite UUID URL in this field.
        pub task_path: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct SearchTaskItemsParams {
        /// Complete current task code or an explicit historic alias, for
        /// example RC32-001 or P1-00001. A local P1-001 can return multiple
        /// documents when the library contains multiple matching projects.
        pub code: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct CreateTaskParams {
        /// Existing library-relative folder for the new task document. Use an empty string for the library root.
        #[serde(default)]
        pub parent_path: String,
        pub title: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct TaskSectionMutationParams {
        pub task_path: String,
        pub title: String,
        /// Revision returned by read_task or the last successful mutation.
        pub expected_revision: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct CreateTaskItemParams {
        pub task_path: String,
        /// Local section ID returned by read_task.
        pub section_id: String,
        pub title: String,
        /// One of discussion, planned, active, or done.
        #[serde(default)]
        pub status: Option<String>,
        #[serde(default)]
        pub tags: Vec<String>,
        /// Item codes (for example P1-001; legacy P1-00001 is also accepted) or opaque item IDs returned by read_task.
        #[serde(default)]
        pub prerequisites: Vec<String>,
        /// One of low, normal, or high. Defaults to normal.
        #[serde(default)]
        pub priority: Option<String>,
        pub expected_revision: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct UpdateTaskItemParams {
        pub task_path: String,
        pub section_id: String,
        pub item_id: String,
        /// Revision returned by read_task or the last successful mutation.
        pub expected_revision: String,
        /// Omit a field to preserve its current value. A status-only patch therefore cannot erase tags or prerequisites.
        pub title: Option<String>,
        pub status: Option<String>,
        pub tags: Option<Vec<String>>,
        pub prerequisites: Option<Vec<String>>,
        /// Omit to preserve the current priority.
        pub priority: Option<String>,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct AttachTaskCommitParams {
        pub task_path: String,
        pub section_id: String,
        pub item_id: String,
        /// HTTP(S) repository commit URL, for example GitHub /commit/<sha>, GitLab /-/commit/<sha>, or Bitbucket /commits/<sha>; optional #diff fragments are allowed.
        pub url: String,
        /// Optional human-readable commit message. Empty messages are omitted.
        pub message: Option<String>,
        /// Revision returned by read_task or the preceding mutation.
        pub expected_revision: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct RecordTaskRunParams {
        pub task_path: String,
        pub section_id: String,
        pub item_id: String,
        /// Stable identifier for one model run. Retrying the same run updates its record.
        pub run_id: String,
        /// Model identifier, when available.
        pub model: Option<String>,
        /// Cumulative duration of this run in seconds, when available. Omit when unavailable.
        pub duration_seconds: Option<u64>,
        /// Total tokens attributed to this run, when available. Omit when unavailable.
        pub total_tokens: Option<u64>,
        /// All input tokens, including cache reads and writes.
        pub input_tokens: Option<u64>,
        /// Input tokens read from the cache.
        pub cached_input_tokens: Option<u64>,
        /// Input tokens written to the cache.
        pub cache_write_input_tokens: Option<u64>,
        /// All output tokens, including reasoning.
        pub output_tokens: Option<u64>,
        /// Reasoning tokens already included in output_tokens.
        pub reasoning_output_tokens: Option<u64>,
        /// Revision returned by read_task or the preceding mutation.
        pub expected_revision: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct DeleteTaskItemParams {
        pub task_path: String,
        pub section_id: String,
        pub item_id: String,
        pub expected_revision: String,
    }

    #[derive(Debug, Deserialize, schemars::JsonSchema)]
    pub struct DeleteTaskSectionParams {
        pub task_path: String,
        pub section_id: String,
        pub expected_revision: String,
    }

    #[derive(Clone)]
    pub struct SelariteMcp {
        library_root: PathBuf,
    }

    impl SelariteMcp {
        pub fn new(library_root: PathBuf) -> Self {
            Self { library_root }
        }

        fn summaries(&self) -> Result<Vec<NoteSummary>, String> {
            indexed_summaries(&self.library_root)
        }

        fn read_note_by_reference(&self, value: &str) -> Result<NoteDocument, String> {
            let parsed = reqwest::Url::parse(value).map_err(|_| "Invalid Selarite URL.".to_owned())?;
            if parsed.scheme() != "selarite" || parsed.host_str() != Some("note")
                || parsed.port().is_some() || !parsed.username().is_empty()
                || parsed.password().is_some() || parsed.query().is_some()
                || parsed.fragment().is_some()
            { return Err("Expected selarite://note/<UUID>.".into()); }
            let segments = parsed.path_segments().map(|s| s.collect::<Vec<_>>()).unwrap_or_default();
            let id = segments.first().filter(|_| segments.len() == 1).ok_or("Expected selarite://note/<UUID>.")?;
            let id = Uuid::parse_str(id).map_err(|_| "Invalid note UUID.")?;
            let mut files = Vec::new();
            collect_note_paths(&self.library_root, &mut files)?;
            let mut matches = Vec::new();
            for file in files {
                let relative = file.strip_prefix(&self.library_root).unwrap_or(&file).to_string_lossy().into_owned();
                if let Ok(note) = read_note_from_library(&self.library_root, &relative) {
                    if Uuid::parse_str(&note.metadata.id).ok() == Some(id) {
                        matches.push(note);
                    }
                }
            }
            if matches.len() > 1 {
                return Err("Note UUID is ambiguous in this library.".into());
            }
            matches.pop().ok_or_else(|| "Unknown or deleted note UUID.".into())
        }

        fn note_json(&self, note_path: &str) -> Result<serde_json::Value, String> {
            let _marker = tasks::with_task_lock(&self.library_root)?;
            let note = if note_path.starts_with("selarite://") {
                self.read_note_by_reference(note_path)?
            } else {
                read_note_from_library(&self.library_root, note_path)?
            };
            Ok(serde_json::json!({
                "path": note.path,
                "content": note.content,
                "metadata": {
                    "id": note.metadata.id,
                    "title": note.metadata.title,
                    "tags": note.metadata.tags,
                    "sources": note.metadata.sources,
                    "subtopics": note.metadata.subtopics,
                    "created": note.metadata.created,
                    "updated": note.metadata.updated,
                }
            }))
        }

        fn tool_result<T: Serialize>(result: Result<T, String>) -> String {
            match result {
                Ok(value) => serde_json::to_string_pretty(&value).unwrap_or_else(|error| {
                    serde_json::json!({ "error": error.to_string() }).to_string()
                }),
                Err(error) => serde_json::json!({ "error": error }).to_string(),
            }
        }
    }

    #[tool_router(server_handler)]
    impl SelariteMcp {
        #[tool(
            description = "List task documents in the selected library. Each result includes its library-relative path, title, revision, section count, and item count. This does not include notes or legacy .selarite/tasks files."
        )]
        fn list_tasks(&self) -> String {
            Self::tool_result(tasks::list_documents(&self.library_root))
        }

        #[tool(
            description = "Find task items across the selected library by a complete current code or explicit historic alias. Matching is case-insensitive and accepts legacy numeric padding; project prefixes are part of identity, so RC32-001 does not match ZZ32-001. The result includes document path/title, section ID, item ID, canonical code, and item title."
        )]
        fn search_task_items(
            &self,
            Parameters(params): Parameters<SearchTaskItemsParams>,
        ) -> String {
            Self::tool_result(tasks::find_items_by_code(&self.library_root, &params.code))
        }

        #[tool(
            description = "Create a new task document as a Markdown file in an existing library folder. The returned document has an explicit task frontmatter discriminator, empty sections, a stable path, and a revision."
        )]
        fn create_task(&self, Parameters(params): Parameters<CreateTaskParams>) -> String {
            Self::tool_result(tasks::create_document(
                &self.library_root,
                &params.parent_path,
                &params.title,
            ))
        }

        #[tool(
            description = "Read one task document by library-relative path or strict Selarite URL selarite://task/<document UUID>[#item=<item UUID>]. URL lookups are scoped to the connected library. Returns title, body, ordered sections, stable item IDs and UUIDs, user-facing item codes, statuses, priorities, item tags, prerequisites, commits, runs, current real path and revision. Document fields include tags, sources (title and URL), subtopics (note UUIDs), created and updated timestamps. An item URL adds targetItem with sectionId, itemId, uuid, code, and title; use the returned path and revision for path-based mutations."
        )]
        fn read_task(&self, Parameters(params): Parameters<TaskPathParams>) -> String {
            Self::tool_result((|| {
                if !params.task_path.starts_with("selarite://") {
                    return tasks::get_document(&self.library_root, &params.task_path)
                        .and_then(|document| serde_json::to_value(document).map_err(|error| error.to_string()));
                }
                let parsed = reqwest::Url::parse(&params.task_path).map_err(|_| "Invalid Selarite URL.".to_owned())?;
                if parsed.scheme() != "selarite" || parsed.host_str() != Some("task")
                    || parsed.port().is_some() || !parsed.username().is_empty()
                    || parsed.password().is_some() || parsed.query().is_some()
                { return Err("Expected selarite://task/<UUID>[#item=<UUID>].".into()); }
                let segments = parsed.path_segments().map(|s| s.collect::<Vec<_>>()).unwrap_or_default();
                let document_id = segments.first().filter(|_| segments.len() == 1).ok_or("Expected selarite://task/<UUID>[#item=<UUID>].")?;
                let document_id = Uuid::parse_str(document_id).map_err(|_| "Invalid task document UUID.")?;
                let target_uuid = match parsed.fragment() {
                    None => None,
                    Some(fragment) => {
                        let value = fragment.strip_prefix("item=").ok_or("Expected task URL fragment #item=<UUID>.")?;
                        if value.is_empty() { return Err("Task item UUID cannot be empty.".into()); }
                        Some(Uuid::parse_str(value).map_err(|_| "Invalid task item UUID.")?)
                    }
                };
                let document = tasks::get_document_by_uuid(&self.library_root, document_id)?;
                let Some(target_uuid) = target_uuid else { return serde_json::to_value(document).map_err(|error| error.to_string()); };
                let target = document.sections.iter().find_map(|section| section.items.iter().find(|item| Uuid::parse_str(&item.uuid).ok() == Some(target_uuid)).map(|item| serde_json::json!({
                    "sectionId": section.id, "itemId": item.id, "uuid": item.uuid, "code": item.code, "title": item.title
                })));
                let Some(target_item) = target else { return Err("Unknown or deleted task item UUID.".into()); };
                let mut value = serde_json::to_value(document).map_err(|error| error.to_string())?;
                value.as_object_mut().ok_or("Task document response is not an object.")?.insert("targetItem".into(), target_item);
                Ok(value)
            })())
        }

        #[tool(
            description = "Record one model run on a task item. run_id identifies the run, so retrying the same run updates its existing record instead of adding a duplicate. duration_seconds and token counters are cumulative for that run; omit unavailable counters. reasoning_output_tokens is a subset of output_tokens; cached_input_tokens is a component of input_tokens. Omitted fields on an existing run are preserved. Returns the complete document and new revision. expected_revision is required."
        )]
        fn record_task_run(&self, Parameters(params): Parameters<RecordTaskRunParams>) -> String {
            Self::tool_result((|| {
                tasks::record_task_run(
                    &self.library_root,
                    &params.task_path,
                    &params.section_id,
                    &params.item_id,
                    tasks::TaskRun {
                        run_id: params.run_id,
                        model: params.model,
                        duration_seconds: params.duration_seconds,
                        total_tokens: params.total_tokens,
                        input_tokens: params.input_tokens,
                        cached_input_tokens: params.cached_input_tokens,
                        cache_write_input_tokens: params.cache_write_input_tokens,
                        output_tokens: params.output_tokens,
                        reasoning_output_tokens: params.reasoning_output_tokens,
                    },
                    Some(&params.expected_revision),
                )
            })())
        }

        #[tool(
            description = "Add an ordered section to one task document. expected_revision is required and the returned document contains the new section and revision."
        )]
        fn add_task_section(
            &self,
            Parameters(params): Parameters<TaskSectionMutationParams>,
        ) -> String {
            Self::tool_result(tasks::add_section(
                &self.library_root,
                &params.task_path,
                &params.title,
                Some(&params.expected_revision),
            ))
        }

        #[tool(
            description = "Create an item in one task document section. section_id accepts its opaque ID or P1-style section code; prerequisites accept opaque IDs or canonical or legacy user-facing item codes. Returns the assigned stable ID and code, all document sections, and the new revision."
        )]
        fn create_task_item(&self, Parameters(params): Parameters<CreateTaskItemParams>) -> String {
            Self::tool_result((|| {
                let document = tasks::get_document(&self.library_root, &params.task_path)?;
                let section_id = tasks::resolve_section_reference(&document, &params.section_id)?;
                let prerequisites =
                    tasks::resolve_item_references(&document, params.prerequisites)?;
                tasks::save_item(
                    &self.library_root,
                    &params.task_path,
                    &section_id,
                    tasks::TaskItem {
                        id: String::new(),
                        uuid: String::new(),
                        title: params.title,
                        status: params.status.unwrap_or_else(|| "planned".to_owned()),
                        tags: params.tags,
                        prerequisites,
                        code: String::new(),
                        aliases: Vec::new(),
                        priority: params.priority.unwrap_or_else(|| "normal".to_owned()),
                        commits: Vec::new(),
                        runs: Vec::new(),
                    },
                    Some(&params.expected_revision),
                )
            })())
        }

        #[tool(
            description = "Partially update one task item. section_id and item_id accept opaque IDs or canonical or legacy user-facing codes. Omitted title, tags, prerequisites, and priority are preserved; a status-only patch cannot erase them. Returns the complete document and new revision."
        )]
        fn update_task_item(&self, Parameters(params): Parameters<UpdateTaskItemParams>) -> String {
            Self::tool_result((|| {
                let document = tasks::get_document(&self.library_root, &params.task_path)?;
                let section_id = tasks::resolve_section_reference(&document, &params.section_id)?;
                let item_id = tasks::resolve_item_reference(&document, &params.item_id)?;
                let existing = document
                    .sections
                    .iter()
                    .find(|section| section.id == section_id)
                    .and_then(|section| section.items.iter().find(|item| item.id == item_id))
                    .cloned()
                    .ok_or_else(|| format!("Unknown task item: {}", params.item_id))?;
                let item = tasks::TaskItem {
                    id: existing.id,
                    uuid: existing.uuid,
                    title: params.title.unwrap_or(existing.title),
                    status: params.status.unwrap_or(existing.status),
                    tags: params.tags.unwrap_or(existing.tags),
                    prerequisites: match params.prerequisites {
                        Some(values) => tasks::resolve_item_references(&document, values)?,
                        None => existing.prerequisites,
                    },
                    code: String::new(),
                    aliases: existing.aliases,
                    priority: params.priority.unwrap_or(existing.priority),
                    commits: existing.commits,
                    runs: existing.runs,
                };
                tasks::save_item(
                    &self.library_root,
                    &params.task_path,
                    &section_id,
                    item,
                    Some(&params.expected_revision),
                )
            })())
        }

        #[tool(
            description = "Attach an external repository commit to a task item. url must be an HTTP(S) commit link with a /commit/<sha>, /commits/<sha>, or /-/commit/<sha> path; GitHub, GitLab, Bitbucket, and compatible self-hosted repositories are supported. The commit ID must be a hexadecimal short/full SHA of 7-64 characters; query parameters and optional #diff fragments are preserved, but credentials are rejected. Duplicate URLs are deduplicated and moved to the front (newest first). expected_revision is required."
        )]
        fn attach_task_commit(
            &self,
            Parameters(params): Parameters<AttachTaskCommitParams>,
        ) -> String {
            Self::tool_result((|| {
                let document = tasks::get_document(&self.library_root, &params.task_path)?;
                let section_id = tasks::resolve_section_reference(&document, &params.section_id)?;
                let item_id = tasks::resolve_item_reference(&document, &params.item_id)?;
                tasks::attach_commit(
                    &self.library_root,
                    &params.task_path,
                    &section_id,
                    &item_id,
                    params.url,
                    params.message,
                    Some(&params.expected_revision),
                )
            })())
        }

        #[tool(
            description = "Delete one item from one task document section, accepting opaque IDs or canonical or legacy user-facing codes and removing its prerequisite links inside that document. expected_revision is required."
        )]
        fn delete_task_item(&self, Parameters(params): Parameters<DeleteTaskItemParams>) -> String {
            Self::tool_result((|| {
                let document = tasks::get_document(&self.library_root, &params.task_path)?;
                let section_id = tasks::resolve_section_reference(&document, &params.section_id)?;
                let item_id = tasks::resolve_item_reference(&document, &params.item_id)?;
                tasks::delete_item(
                    &self.library_root,
                    &params.task_path,
                    &section_id,
                    &item_id,
                    Some(&params.expected_revision),
                )
            })())
        }

        #[tool(
            description = "Delete one section and its items from one task document, removing prerequisite links to those items only within that document. expected_revision is required."
        )]
        fn delete_task_section(
            &self,
            Parameters(params): Parameters<DeleteTaskSectionParams>,
        ) -> String {
            Self::tool_result(tasks::delete_section(
                &self.library_root,
                &params.task_path,
                &params.section_id,
                Some(&params.expected_revision),
            ))
        }

        #[tool(
            description = "Search the selected Selarite library by title, full note text, brief, and tags. This tool does not modify notes."
        )]
        fn search_notes(&self, Parameters(params): Parameters<SearchNotesParams>) -> String {
            Self::tool_result((|| {
                let query = params.query.trim().to_lowercase();
                let required_tags = params
                    .tags
                    .iter()
                    .map(|tag| tag.to_lowercase())
                    .collect::<Vec<_>>();
                let limit = params.limit.unwrap_or(20).clamp(1, 50);
                let results = self
                    .summaries()?
                    .into_iter()
                    .filter(|summary| {
                        let note = read_note_from_library(&self.library_root, &summary.path).ok();
                        let matches_query = query.is_empty()
                            || [
                                summary.title.as_str(),
                                summary.brief.as_str(),
                                note.as_ref()
                                    .map(|value| value.content.as_str())
                                    .unwrap_or(""),
                            ]
                            .iter()
                            .any(|value| value.to_lowercase().contains(&query))
                            || summary
                                .tags
                                .iter()
                                .any(|tag| tag.to_lowercase().contains(&query));
                        let matches_tags = required_tags.iter().all(|tag| {
                            summary
                                .tags
                                .iter()
                                .any(|note_tag| note_tag.eq_ignore_ascii_case(tag))
                        });
                        matches_query && matches_tags
                    })
                    .take(limit)
                    .collect::<Vec<_>>();
                Ok(results)
            })())
        }

        #[tool(
            description = "Read one Selarite Markdown note by library-relative path or strict Selarite URL selarite://note/<UUID>. URL lookups are scoped to the connected library. Returns the real current path, content, UUID, tags, sources, dates, and subtopic links. This tool does not modify notes."
        )]
        fn read_note(
            &self,
            Parameters(NotePathParams { note_path }): Parameters<NotePathParams>,
        ) -> String {
            Self::tool_result(self.note_json(&note_path))
        }

        #[tool(
            description = "List every note in the selected Selarite library with its title, path, tags, brief, and subtopic links. This tool does not modify notes."
        )]
        fn list_notes(&self) -> String {
            Self::tool_result(self.summaries())
        }

        #[tool(
            description = "List the eight most recently modified notes in the selected Selarite library. This tool does not modify notes."
        )]
        fn get_recent_notes(&self) -> String {
            Self::tool_result((|| {
                let mut notes = Vec::new();
                collect_recent_notes(&self.library_root, &mut notes)?;
                notes.sort_by(|left, right| right.1.cmp(&left.1));
                Ok(notes
                    .into_iter()
                    .take(8)
                    .map(|(path, _)| RecentNote {
                        name: path
                            .file_stem()
                            .and_then(|value| value.to_str())
                            .unwrap_or("Untitled")
                            .to_owned(),
                        path: path
                            .strip_prefix(&self.library_root)
                            .unwrap_or(&path)
                            .to_string_lossy()
                            .into_owned(),
                    })
                    .collect::<Vec<_>>())
            })())
        }

        #[tool(
            description = "Return direct subtopics, parent notes, and tag-related notes for one note. This tool does not modify notes."
        )]
        fn get_related_notes(
            &self,
            Parameters(NotePathParams { note_path }): Parameters<NotePathParams>,
        ) -> String {
            Self::tool_result((|| {
                let note = read_note_from_library(&self.library_root, &note_path)?;
                let summaries = self.summaries()?;
                let subtopics = summaries
                    .iter()
                    .filter(|summary| note.metadata.subtopics.contains(&summary.id))
                    .collect::<Vec<_>>();
                let parents = summaries
                    .iter()
                    .filter(|summary| summary.subtopics.contains(&note.metadata.id))
                    .collect::<Vec<_>>();
                let related_by_tags = summaries
                    .iter()
                    .filter(|summary| {
                        summary.id != note.metadata.id
                            && !summary.tags.is_empty()
                            && summary
                                .tags
                                .iter()
                                .any(|tag| note.metadata.tags.contains(tag))
                    })
                    .collect::<Vec<_>>();
                Ok(serde_json::json!({
                    "notePath": note.path,
                    "subtopics": subtopics,
                    "parents": parents,
                    "relatedByTags": related_by_tags,
                }))
            })())
        }

        #[tool(
            description = "List the memory flashcards attached to one Selarite note, including their stable IDs, review state, and collection revision."
        )]
        fn list_flashcards(
            &self,
            Parameters(NotePathParams { note_path }): Parameters<NotePathParams>,
        ) -> String {
            Self::tool_result(flashcards_for_note(&self.library_root, &note_path))
        }

        #[tool(
            description = "Create a memory flashcard for one Selarite note. Use only after the user directly asks to create or save the card. This does not edit the note text."
        )]
        fn create_flashcard(
            &self,
            Parameters(params): Parameters<CreateFlashcardParams>,
        ) -> String {
            Self::tool_result(create_flashcard_in_library(
                &self.library_root,
                &params.note_path,
                &params.question,
                &params.answer,
                params.expected_revision,
            ))
        }

        #[tool(
            description = "Update the question and answer of an existing memory flashcard. The expected revision prevents silently overwriting an external edit. This does not edit the note text."
        )]
        fn update_flashcard(
            &self,
            Parameters(params): Parameters<UpdateFlashcardParams>,
        ) -> String {
            Self::tool_result(update_flashcard_in_library(
                &self.library_root,
                &params.note_path,
                &params.card_id,
                &params.question,
                &params.answer,
                Some(params.expected_revision),
            ))
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use serde_json::Value;

        #[test]
        fn task_documents_workflow_is_scoped_and_status_patch_preserves_fields() {
            let root = std::env::temp_dir().join(format!("selarite-mcp-test-{}", Uuid::new_v4()));
            fs::create_dir_all(root.join(SELARITE_DIRECTORY)).unwrap();
            fs::write(root.join(MARKER_FILE), "{}").unwrap();
            fs::create_dir(root.join("Nested")).unwrap();
            fs::write(
                root.join("Note.md"),
                "---\nid: note-1\ntitle: Note\ntags: []\nsubtopics: []\n---\n\n# Note\n",
            )
            .unwrap();
            let server = SelariteMcp::new(root.clone());
            let created: Value =
                serde_json::from_str(&server.create_task(Parameters(CreateTaskParams {
                    parent_path: String::new(),
                    title: "Work schedules".into(),
                })))
                .unwrap();
            let task_path = created["path"].as_str().unwrap().to_owned();
            let section: Value = serde_json::from_str(&server.add_task_section(Parameters(
                TaskSectionMutationParams {
                    task_path: task_path.clone(),
                    title: "NPC".into(),
                    expected_revision: created["revision"].as_str().unwrap().into(),
                },
            )))
            .unwrap();
            let section_id = section["sections"][0]["id"].as_str().unwrap().to_owned();
            let first: Value =
                serde_json::from_str(&server.create_task_item(Parameters(CreateTaskItemParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    title: "Implement".into(),
                    status: None,
                    tags: vec!["simulation".into()],
                    prerequisites: Vec::new(),
                    priority: None,
                    expected_revision: section["revision"].as_str().unwrap().into(),
                })))
                .unwrap();
            let first_id = first["sections"][0]["items"][0]["id"]
                .as_str()
                .unwrap()
                .to_owned();
            let second: Value =
                serde_json::from_str(&server.create_task_item(Parameters(CreateTaskItemParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    title: "Review".into(),
                    status: None,
                    tags: vec!["simulation".into()],
                    prerequisites: vec![first_id],
                    priority: None,
                    expected_revision: first["revision"].as_str().unwrap().into(),
                })))
                .unwrap();
            let second_id = second["sections"][0]["items"][1]["id"]
                .as_str()
                .unwrap()
                .to_owned();
            let updated: Value =
                serde_json::from_str(&server.update_task_item(Parameters(UpdateTaskItemParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    item_id: second_id.clone(),
                    expected_revision: second["revision"].as_str().unwrap().into(),
                    title: None,
                    status: Some("done".into()),
                    tags: None,
                    prerequisites: None,
                    priority: None,
                })))
                .unwrap();
            assert_eq!(updated["sections"][0]["items"][1]["status"], "done");
            assert_eq!(
                updated["sections"][0]["items"][1]["tags"],
                serde_json::json!(["simulation"])
            );
            assert_eq!(
                updated["sections"][0]["items"][1]["prerequisites"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
            let run_recorded: Value =
                serde_json::from_str(&server.record_task_run(Parameters(RecordTaskRunParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    item_id: second_id.clone(),
                    run_id: "run-1".into(),
                    model: Some("gpt-test".into()),
                    duration_seconds: Some(12),
                    total_tokens: Some(345),
                    input_tokens: None,
                    cached_input_tokens: None,
                    cache_write_input_tokens: None,
                    output_tokens: None,
                    reasoning_output_tokens: None,
                    expected_revision: updated["revision"].as_str().unwrap().into(),
                })))
                .unwrap();
            assert_eq!(
                run_recorded["sections"][0]["items"][1]["runs"][0]["runId"],
                "run-1"
            );
            assert_eq!(
                run_recorded["sections"][0]["items"][1]["runs"][0]["durationSeconds"],
                12
            );
            let retried: Value =
                serde_json::from_str(&server.record_task_run(Parameters(RecordTaskRunParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    item_id: second_id.clone(),
                    run_id: "run-1".into(),
                    model: None,
                    duration_seconds: Some(20),
                    total_tokens: None,
                    input_tokens: None,
                    cached_input_tokens: None,
                    cache_write_input_tokens: None,
                    output_tokens: None,
                    reasoning_output_tokens: None,
                    expected_revision: run_recorded["revision"].as_str().unwrap().into(),
                })))
                .unwrap();
            assert_eq!(
                retried["sections"][0]["items"][1]["runs"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
            assert_eq!(
                retried["sections"][0]["items"][1]["runs"][0]["model"],
                "gpt-test"
            );
            assert_eq!(
                retried["sections"][0]["items"][1]["runs"][0]["totalTokens"],
                345
            );
            assert_eq!(
                retried["sections"][0]["items"][1]["runs"][0]["durationSeconds"],
                20
            );
            let invalid_run: Value =
                serde_json::from_str(&server.record_task_run(Parameters(RecordTaskRunParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    item_id: second_id.clone(),
                    run_id: "  ".into(),
                    model: None,
                    duration_seconds: None,
                    total_tokens: None,
                    input_tokens: None,
                    cached_input_tokens: None,
                    cache_write_input_tokens: None,
                    output_tokens: None,
                    reasoning_output_tokens: None,
                    expected_revision: retried["revision"].as_str().unwrap().into(),
                })))
                .unwrap();
            assert!(invalid_run["error"].as_str().unwrap().contains("Run ID"));
            let stale: Value =
                serde_json::from_str(&server.update_task_item(Parameters(UpdateTaskItemParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    item_id: second_id,
                    expected_revision: second["revision"].as_str().unwrap().into(),
                    title: None,
                    status: Some("active".into()),
                    tags: None,
                    prerequisites: None,
                    priority: None,
                })))
                .unwrap();
            assert!(stale["error"].is_string());

            let nested: Value =
                serde_json::from_str(&server.create_task(Parameters(CreateTaskParams {
                    parent_path: "Nested".into(),
                    title: "Other plan".into(),
                })))
                .unwrap();
            assert_eq!(nested["path"], "Nested/Other plan.md");
            let listed: Value = serde_json::from_str(&server.list_tasks()).unwrap();
            assert_eq!(listed.as_array().unwrap().len(), 2);
            let notes: Value = serde_json::from_str(&server.list_notes()).unwrap();
            assert_eq!(notes.as_array().unwrap().len(), 1);
            assert_eq!(notes[0]["path"], "Note.md");

            let deleted_item: Value = serde_json::from_str(
                &server.delete_task_item(Parameters(DeleteTaskItemParams {
                    task_path: task_path.clone(),
                    section_id: section_id.clone(),
                    item_id: retried["sections"][0]["items"][1]["id"]
                        .as_str()
                        .unwrap()
                        .into(),
                    expected_revision: retried["revision"].as_str().unwrap().into(),
                })),
            )
            .unwrap();
            let deleted_section: Value = serde_json::from_str(&server.delete_task_section(
                Parameters(DeleteTaskSectionParams {
                    task_path,
                    section_id,
                    expected_revision: deleted_item["revision"].as_str().unwrap().into(),
                }),
            ))
            .unwrap();
            assert!(deleted_section["sections"].as_array().unwrap().is_empty());
            fs::remove_dir_all(root).unwrap();
        }
    }
}

pub fn run_mcp_server(library_path: &str) -> Result<(), String> {
    use rmcp::{transport::stdio, ServiceExt};

    let root = library_root(library_path)?;
    let runtime = tokio::runtime::Runtime::new()
        .map_err(|error| format!("Could not start the MCP runtime: {error}"))?;
    runtime.block_on(async move {
        let server = mcp::SelariteMcp::new(root)
            .serve(stdio())
            .await
            .map_err(|error| format!("Could not start the MCP server: {error}"))?;
        server
            .waiting()
            .await
            .map_err(|error| format!("The MCP server stopped unexpectedly: {error}"))?;
        Ok(())
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            search::search_library_entries,
            startup_state,
            inspect_library,
            open_library,
            create_library,
            clone_library,
            library_tree,
            documents::library_link_targets,
            documents::move_library_document,
            workspace_session,
            save_workspace_session,
            recent_notes,
            note_summaries,
            library_templates,
            library_tags,
            create_library_tag,
            create_note,
            read_note,
            write_note,
            drawing::load_note_drawing,
            drawing::save_note_drawing,
            drawing::get_note_drawing_preview,
            rename_note,
            rename_folder,
            delete_note,
            delete_folder,
            create_folder,
            reveal_in_finder,
            open_task_commit,
            open_external_url,
            git_overview,
            commit_library_changes,
            push_library,
            set_library_remote,
            mcp_connection_config,
            tasks::list_task_documents,
            tasks::get_task_document,
            tasks::find_task_items_by_code,
            tasks::get_folder_task_prefix,
            tasks::set_folder_task_prefix,
            tasks::create_task_document,
            tasks::add_task_section,
            tasks::save_task_item,
            tasks::update_task_metadata,
            tasks::delete_task_section,
            tasks::delete_task_item,
            tasks::rename_task_document,
            tasks::delete_task_document,
            list_flashcards,
            create_flashcard,
            update_flashcard,
            delete_flashcard,
            due_flashcards,
            review_flashcard,
            llm_settings,
            save_llm_settings_command,
            test_llm_connection,
            llm_models,
            note_chat,
            clear_note_chat,
            count_note_context,
            chat_with_note,
            summarize_note_chat
        ])
        .run(tauri::generate_context!())
        .expect("error while running Selarite");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_library_path() -> PathBuf {
        std::env::temp_dir().join(format!("selarite-library-test-{}", Uuid::new_v4()))
    }

    fn write_test_note(root: &Path, relative: &str, title: &str) -> NoteDocument {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().expect("note parent")).expect("create note folder");
        let metadata = new_metadata(title).expect("create note metadata");
        let content = format!("# {title}\n");
        fs::write(&path, format!("{}{}", metadata_header(&metadata), content))
            .expect("write test note");
        NoteDocument {
            path: relative.to_owned(),
            content,
            metadata,
        }
    }

    #[test]
    fn reads_chat_history_saved_before_context_tokens_were_added() {
        let chat: NoteChat = serde_json::from_str(r#"{"messages":[],"summary":null}"#)
            .expect("read legacy note chat");
        assert_eq!(chat.context_tokens, None);
    }

    #[test]
    fn builds_token_count_payload_from_the_same_openai_context() {
        let body = openai_response_body(
            "gpt-test",
            serde_json::json!([
                { "role": "system", "content": "Note context" },
                { "role": "user", "content": "Question" }
            ]),
            false,
        );
        assert_eq!(body["model"], "gpt-test");
        assert_eq!(body["input"][0]["role"], "system");
        assert_eq!(body["input"][0]["content"], "Note context");
        assert_eq!(body["input"][1]["content"], "Question");
    }

    #[test]
    fn keeps_system_context_as_input_when_chat_history_is_empty() {
        let body = openai_response_body(
            "gpt-test",
            serde_json::json!([{ "role": "system", "content": "Note context" }]),
            false,
        );
        assert_eq!(body["input"].as_array().map(Vec::len), Some(1));
    }

    #[test]
    fn enables_web_search_only_when_requested() {
        let body = openai_response_body(
            "gpt-test",
            serde_json::json!([{ "role": "user", "content": "Current news" }]),
            true,
        );
        assert_eq!(body["tools"][0]["type"], "web_search");
    }

    #[test]
    fn recognizes_a_library_with_marker_and_git_directory() {
        let path = temporary_library_path();
        fs::create_dir_all(path.join(".git")).expect("create Git directory");
        fs::write(
            path.join(MARKER_FILE),
            r#"{
              "formatVersion": 1,
              "libraryId": "test-library",
              "displayName": "Test library",
              "createdAt": "2026-11-28T00:00:00Z"
            }"#,
        )
        .expect("write marker");

        let inspection = inspect_library_path(&path).expect("inspect library");

        assert_eq!(inspection.kind, "valid");
        assert_eq!(
            inspection.library.expect("library summary").display_name,
            "Test library"
        );
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn rejects_a_regular_folder_without_a_marker() {
        let path = temporary_library_path();
        fs::create_dir_all(&path).expect("create folder");

        let inspection = inspect_library_path(&path).expect("inspect folder");

        assert_eq!(inspection.kind, "notLibrary");
        assert!(inspection.library.is_none());
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn creates_starter_templates_inside_the_library() {
        let path = temporary_library_path();
        fs::create_dir_all(&path).expect("create library folder");

        ensure_default_templates(&path).expect("create starter templates");

        assert!(templates_path(&path).join("Blank note.md").is_file());
        assert!(templates_path(&path).join("Study topic.md").is_file());
        assert!(templates_path(&path).join("News.md").is_file());
        assert!(templates_path(&path).join("Repository.md").is_file());
        assert!(templates_path(&path).join("Runbook.md").is_file());
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn rebuilds_a_guid_index_and_migrates_path_subtopics() {
        let path = temporary_library_path();
        fs::create_dir_all(&path).expect("create library folder");
        fs::write(path.join("Child.md"), "# Child\n").expect("write child");
        fs::write(path.join("Parent.md"), "---\ntitle: \"Parent\"\nsubtopics: [\"Child.md\"]\n---\n\n# Parent\n\n[Child](Child.md)\n").expect("write parent");

        rebuild_library_index(&path).expect("rebuild index");

        let parent = read_note_from_library(&path, "Parent.md").expect("read parent");
        let child = read_note_from_library(&path, "Child.md").expect("read child");
        let index = load_library_index(&path).expect("read index");
        assert!(!parent.metadata.id.is_empty());
        assert_eq!(parent.metadata.subtopics, vec![child.metadata.id.clone()]);
        assert!(parent
            .content
            .contains(&format!("selarite://note/{}", child.metadata.id)));
        assert_eq!(index.notes.len(), 2);

        fs::remove_file(index_path(&path)).expect("remove index");
        ensure_library_index(&path).expect("rebuild missing index");
        assert_eq!(
            load_library_index(&path)
                .expect("read rebuilt index")
                .notes
                .len(),
            2
        );
        assert!(fs::read_to_string(path.join(".gitignore"))
            .expect("read gitignore")
            .contains(INDEX_IGNORE_RULE));
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn updates_only_index_paths_when_a_folder_is_renamed() {
        let path = temporary_library_path();
        let source_folder = path.join("Physics");
        fs::create_dir_all(&source_folder).expect("create folder");
        fs::write(source_folder.join("Proton.md"), "# Proton\n").expect("write note");
        rebuild_library_index(&path).expect("rebuild index");

        fs::rename(&source_folder, path.join("Fundamentals")).expect("rename folder");
        rename_indexed_folder(&path, "Physics", "Fundamentals").expect("update index");

        let index = load_library_index(&path).expect("read index");
        assert_eq!(index.notes[0].path, "Fundamentals/Proton.md");
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn persists_flashcards_and_rejects_a_stale_revision() {
        let path = temporary_library_path();
        fs::create_dir_all(&path).expect("create library folder");
        let note = write_test_note(&path, "Fusion.md", "Fusion");

        let created = create_flashcard_in_library(
            &path,
            &note.path,
            "Why do nuclei repel?",
            "They have the same positive charge.",
            Some(0),
        )
        .expect("create flashcard");

        assert_eq!(created.revision, 1);
        assert_eq!(created.cards.len(), 1);
        assert!(flashcards_path(&path, &note.metadata.id)
            .expect("flashcard path")
            .is_file());
        let stale = update_flashcard_in_library(
            &path,
            &note.path,
            &created.cards[0].id,
            "Changed question",
            "Changed answer",
            Some(0),
        );
        assert!(stale
            .expect_err("reject stale update")
            .contains("changed in another window"));
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn collects_due_flashcards_recursively_without_sibling_folders() {
        let path = temporary_library_path();
        fs::create_dir_all(&path).expect("create library folder");
        let nested = write_test_note(&path, "Fusion/Physics/Plasma.md", "Plasma");
        let sibling = write_test_note(&path, "Chemistry/Atoms.md", "Atoms");
        rebuild_library_index(&path).expect("build index");
        create_flashcard_in_library(&path, &nested.path, "Plasma?", "Ionized matter.", Some(0))
            .expect("create nested card");
        create_flashcard_in_library(&path, &sibling.path, "Atom?", "A basic unit.", Some(0))
            .expect("create sibling card");

        let due = due_flashcards_in_scope(&path, "folder", "Fusion").expect("collect due cards");

        assert_eq!(due.len(), 1);
        assert_eq!(due[0].note_path, nested.path);
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn schedules_review_ratings_in_utc() {
        let mut card = Flashcard {
            id: Uuid::new_v4().to_string(),
            note_id: Uuid::new_v4().to_string(),
            question: "Question".to_owned(),
            answer: "Answer".to_owned(),
            created_at: "2026-11-30T00:00:00Z".to_owned(),
            updated_at: "2026-11-30T00:00:00Z".to_owned(),
            due_at: None,
            interval_days: 0,
            repetitions: 0,
            lapses: 0,
            last_rating: None,
        };
        let reviewed_at =
            OffsetDateTime::parse("2026-11-30T00:00:00Z", &Rfc3339).expect("parse review time");

        schedule_flashcard(&mut card, "good", reviewed_at).expect("schedule card");

        assert_eq!(card.interval_days, 1);
        assert_eq!(card.repetitions, 1);
        assert_eq!(card.due_at.as_deref(), Some("2026-12-01T00:00:00Z"));
    }

    #[test]
    fn separates_metadata_from_the_editor_content() {
        let source = "---\ntitle: \"Nuclear fusion\"\ntags: [\"physics\"]\ndescription: \"A process\"\nsources: []\ncreated: 2026-11-28T00:00:00Z\nupdated: 2026-11-28T00:00:00Z\n---\n\n## In brief\n";

        let note = parse_note(source, "fallback");

        assert_eq!(note.metadata.title, "Nuclear fusion");
        assert_eq!(note.metadata.tags, vec!["physics"]);
        assert_eq!(note.content, "\n## In brief");
    }

    #[test]
    fn removes_legacy_sources_from_editor_content() {
        let body = "# Note\n\n## Explanation\nText\n\n## Sources\n- Old link\n";
        assert_eq!(
            strip_legacy_sources_section(body),
            "# Note\n\n## Explanation\nText"
        );
    }

    #[test]
    fn skips_html_tags_when_extracting_a_brief() {
        assert_eq!(
            note_brief("## In brief\n<br>\nA short explanation."),
            "A short explanation."
        );
    }

    #[test]
    fn detects_a_cycle_between_subtopics() {
        let edges = HashMap::from([
            ("fusion.md".to_owned(), vec!["proton.md".to_owned()]),
            ("proton.md".to_owned(), vec!["fusion.md".to_owned()]),
        ]);
        assert!(reaches_note(
            &edges,
            "proton.md",
            "fusion.md",
            &mut HashSet::new()
        ));
    }

    #[test]
    fn tree_types_task_files_but_note_walkers_exclude_them() {
        let path = temporary_library_path();
        fs::create_dir_all(&path).expect("create library folder");
        fs::write(path.join(MARKER_FILE), "{}").expect("write marker");
        let note = write_test_note(&path, "Note.md", "Note");
        let task = tasks::create_document(&path, "", "Plan").expect("create task");

        let tree = entry_tree(&path, &path).expect("read tree");
        let kinds = tree
            .iter()
            .map(|entry| (entry.path.as_str(), entry.kind.as_str()))
            .collect::<HashMap<_, _>>();
        assert_eq!(kinds.get(note.path.as_str()), Some(&"note"));
        assert_eq!(kinds.get(task.path.as_str()), Some(&"task"));

        rebuild_library_index(&path).expect("rebuild note index");
        let summaries = indexed_summaries(&path).expect("read note summaries");
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].path, note.path);
        let mut recent = Vec::new();
        collect_recent_notes(&path, &mut recent).expect("read recent notes");
        assert_eq!(recent.len(), 1);
        assert_eq!(
            recent[0].0.strip_prefix(&path).unwrap(),
            Path::new(&note.path)
        );
        assert!(read_note_from_library(&path, &task.path).is_err());

        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn hides_only_managed_root_diagrams_from_library_tree() {
        let path = temporary_library_path();
        fs::create_dir_all(path.join("assets/diagrams")).expect("create managed diagrams");
        fs::write(path.join("assets/diagrams/example.svg"), "<svg />").expect("write preview");

        let tree = entry_tree(&path, &path).expect("read tree");
        assert!(tree.iter().all(|entry| entry.path != "assets"));

        fs::create_dir_all(path.join("assets/user-folder")).expect("create user asset folder");
        fs::write(path.join("assets/user-folder/Note.md"), "# User note")
            .expect("write user asset");
        let tree = entry_tree(&path, &path).expect("read tree with user asset");
        let assets = tree
            .iter()
            .find(|entry| entry.path == "assets")
            .expect("preserve root assets with user content");
        assert!(assets
            .children
            .iter()
            .all(|entry| entry.path != "assets/diagrams"));
        assert!(assets
            .children
            .iter()
            .any(|entry| entry.path == "assets/user-folder"));
        fs::remove_dir_all(path).expect("remove test directory");
    }

    #[test]
    fn excludes_non_chat_models_from_the_llm_picker() {
        assert!(supports_chat_completions("gpt-4.1-mini"));
        assert!(supports_chat_completions("qwen2.5-72b-instruct"));
        assert!(!supports_chat_completions("text-embedding-3-large"));
        assert!(!supports_chat_completions("gpt-3.5-turbo-instruct"));
        assert!(!supports_chat_completions("text-davinci-003"));
        assert!(!supports_chat_completions("gpt-4o-mini-tts"));
        assert!(!supports_chat_completions("whisper-1"));
        assert!(!supports_chat_completions("dall-e-3"));
        assert!(!supports_chat_completions("omni-moderation-latest"));
        assert!(!supports_chat_completions("gpt-4o-realtime-preview"));
        assert!(!supports_chat_completions("web-search-preview"));
        assert!(!supports_chat_completions("health-care-preview"));
    }

    #[test]
    fn keeps_only_current_openai_models_in_product_order() {
        assert_eq!(current_openai_model_priority("gpt-6.2-sol"), Some(0));
        assert_eq!(current_openai_model_priority("gpt-5.6-luna"), Some(9));
        assert_eq!(
            current_openai_model_priority("gpt-6.2-sol-2026-09-01"),
            None
        );
        assert_eq!(current_openai_model_priority("gpt-audio-1.5"), None);
        assert_eq!(current_openai_model_priority("gpt-5.4-pro"), None);
    }
}
