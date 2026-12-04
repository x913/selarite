use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{inspect_library_path, MARKER_FILE, SELARITE_DIRECTORY};

const TASK_PREFIX_MARKER: &str = ".selarite-task-prefix";
const TASK_CODES_FILE: &str = "task-codes.json";

fn io_error(error: std::io::Error) -> String {
    format!("Could not access task files: {error}")
}

fn regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(format!("Expected a regular file at {}.", path.display())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_error(error)),
    }
}

fn library_marker(root: &Path) -> Result<File, String> {
    let path = root.join(MARKER_FILE);
    if !regular_file(&path)? {
        return Err("Missing library marker.".into());
    }
    File::open(path).map_err(io_error)
}

pub(super) fn write_atomic(path: &Path, data: &str) -> Result<(), String> {
    let temporary = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut file = File::create_new(&temporary).map_err(io_error)?;
    let result = file
        .write_all(data.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    if let Err(error) = result.and_then(|_| fs::rename(&temporary, path)) {
        let _ = fs::remove_file(&temporary);
        return Err(io_error(error));
    }
    Ok(())
}

fn revision(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderTaskPrefix {
    pub prefix: Option<String>,
    pub effective_prefix: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskCodeState {
    #[serde(default)]
    next_sections: BTreeMap<String, u64>,
    #[serde(default)]
    next_items: BTreeMap<String, u64>,
}

fn selarite_directory(root: &Path, create: bool) -> Result<PathBuf, String> {
    let path = root.join(SELARITE_DIRECTORY);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound && create => {
            fs::create_dir(&path).map_err(io_error)?;
            fs::symlink_metadata(&path).map_err(io_error)?
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err("Missing .selarite directory.".into());
        }
        Err(error) => return Err(io_error(error)),
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("The .selarite path must be a real directory.".into());
    }
    Ok(path)
}

fn task_codes_path(root: &Path) -> Result<PathBuf, String> {
    Ok(selarite_directory(root, false)?.join(TASK_CODES_FILE))
}

fn load_code_state(root: &Path) -> Result<TaskCodeState, String> {
    let directory = root.join(SELARITE_DIRECTORY);
    if matches!(fs::symlink_metadata(&directory), Err(error) if error.kind() == ErrorKind::NotFound) {
        return Ok(TaskCodeState::default());
    }
    let path = task_codes_path(root)?;
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(TaskCodeState::default()),
        Err(error) => return Err(io_error(error)),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("The task code ledger must be a regular file.".into());
        }
        Ok(_) => {}
    }
    serde_json::from_str(&fs::read_to_string(path).map_err(io_error)?)
        .map_err(|error| format!("Could not read task code state: {error}"))
}

fn save_code_state(root: &Path, state: &TaskCodeState) -> Result<(), String> {
    let directory = selarite_directory(root, true)?;
    let data = serde_json::to_string_pretty(state).map_err(|error| error.to_string())?;
    write_atomic(&directory.join(TASK_CODES_FILE), &data)
}

fn normalize_prefix(value: &str) -> Result<String, String> {
    let value = value.trim().to_ascii_uppercase();
    if value.is_empty() { return Err("Task prefix cannot be empty.".into()); }
    if value == "P" || value.len() > 12 || !value.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return Err("Task prefix must contain only letters and cannot be the default P prefix.".into());
    }
    Ok(value)
}

fn checked_folder(root: &Path, folder: &str) -> Result<PathBuf, String> {
    let relative = if folder.trim().is_empty() { PathBuf::new() } else { PathBuf::from(folder) };
    if relative.components().any(|component| !matches!(component, std::path::Component::Normal(_))) {
        return Err("The task folder must stay inside the library.".into());
    }
    let path = checked_task_path(root, &relative)?;
    if !path.is_dir() { return Err("The selected task folder no longer exists.".into()); }
    Ok(path)
}

fn direct_folder_prefix(folder: &Path) -> Result<Option<String>, String> {
    let path = folder.join(TASK_PREFIX_MARKER);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            return Err(format!("Task prefix marker cannot be a symbolic link: {}", path.display()));
        }
        Ok(metadata) if !metadata.is_file() => {
            return Err(format!("Task prefix marker must be a regular file: {}", path.display()));
        }
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
        _ => {}
    }
    let value = fs::read_to_string(path).map_err(io_error)?;
    Ok(Some(normalize_prefix(&value)?))
}

fn effective_prefix(root: &Path, folder: &Path) -> Result<(Option<String>, String), String> {
    let mut current = folder.to_owned();
    loop {
        if let Some(prefix) = direct_folder_prefix(&current)? {
            return Ok((if current == folder { Some(prefix.clone()) } else { None }, prefix));
        }
        if current == root { break; }
        let Some(parent) = current.parent() else { break; };
        current = parent.to_owned();
    }
    Ok((None, "P".into()))
}

pub(super) fn get_task_prefix(root: &Path, folder: &str) -> Result<FolderTaskPrefix, String> {
    let folder = checked_folder(root, folder)?;
    let (prefix, effective_prefix) = effective_prefix(root, &folder)?;
    Ok(FolderTaskPrefix { prefix, effective_prefix })
}

fn marker_write(path: &Path, value: &str) -> Result<(), String> {
    if let Ok(metadata) = fs::symlink_metadata(path.join(TASK_PREFIX_MARKER)) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!(
                "Task prefix marker must be a regular file: {}",
                path.join(TASK_PREFIX_MARKER).display()
            ));
        }
    }
    write_atomic(&path.join(TASK_PREFIX_MARKER), value)
}

fn task_files_under(current: &Path, output: &mut Vec<PathBuf>) -> Result<(), String> {
    for entry in fs::read_dir(current).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE || name == TASK_PREFIX_MARKER { continue; }
        let kind = entry.file_type().map_err(io_error)?;
        if kind.is_dir() {
            // A nested project owns its own namespace; do not recode it while
            // migrating an ancestor. Empty nested projects are still visited
            // by marker validation, but their documents are not included.
            if path != current && direct_folder_prefix(&path)?.is_some() { continue; }
            task_files_under(&path, output)?;
        }
        else if kind.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")) { output.push(path); }
    }
    Ok(())
}

struct PrefixChangePlan {
    state: TaskCodeState,
    documents: Vec<(PathBuf, String)>,
}

fn plan_prefix_change(root: &Path, folder: &Path, prefix: &str) -> Result<PrefixChangePlan, String> {
    let mut files = Vec::new();
    task_files_under(folder, &mut files)?;
    files.sort();
    let mut state = load_code_state(root)?;
    let mut plans = Vec::new();
    for file in files {
        let source = fs::read_to_string(&file).map_err(io_error)?;
        let (mut header, body) = match task_body_and_header(&source) {
            Ok(value) => value,
            Err(error) if is_task_document_candidate_source(&source) => return Err(error),
            Err(_) => continue,
        };
        normalize_task_document(&mut header, false)?;
        let changed = canonicalize_project_header(&mut header, prefix, &mut state)?;
        if changed {
            let rendered = render_task_document(&header, body)?;
            plans.push((file, rendered));
        }
    }
    let _ = root;
    Ok(PrefixChangePlan { state, documents: plans })
}

fn validate_prefix_markers(
    root: &Path,
    current: &Path,
    target: &Path,
    prefix: &str,
) -> Result<(), String> {
    if let Some(existing) = direct_folder_prefix(current)? {
        if current != target && existing.eq_ignore_ascii_case(prefix) {
            return Err(format!(
                "Task prefix {prefix} is already configured for another project."
            ));
        }
    }
    for entry in fs::read_dir(current).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE {
            continue;
        }
        let kind = entry.file_type().map_err(io_error)?;
        if kind.is_dir() {
            validate_prefix_markers(root, &path, target, prefix)?;
        } else if kind.is_symlink() && path.file_name().is_some_and(|name| name == TASK_PREFIX_MARKER) {
            return Err(format!("Task prefix marker cannot be a symbolic link: {}", path.display()));
        }
    }
    let _ = root;
    Ok(())
}

pub(super) fn set_task_prefix(root: &Path, folder: &str, prefix: &str) -> Result<FolderTaskPrefix, String> {
    let _marker = with_task_lock(root)?;
    let folder_path = checked_folder(root, folder)?;
    let prefix = prefix.trim();
    if prefix.is_empty() {
        let marker = folder_path.join(TASK_PREFIX_MARKER);
        let _ = direct_folder_prefix(&folder_path)?;
        let inherited = if folder_path == root {
            "P".to_owned()
        } else {
            effective_prefix(root, folder_path.parent().unwrap_or(root))?.1
        };
        let plan = plan_prefix_change(root, &folder_path, &inherited)?;
        save_code_state(root, &plan.state)?;
        if marker.exists() { fs::remove_file(marker).map_err(io_error)?; }
        for (file, rendered) in plan.documents { write_atomic(&file, &rendered)?; }
    } else {
        let prefix = normalize_prefix(prefix)?;
        validate_prefix_markers(root, root, &folder_path, &prefix)?;
        let plan = plan_prefix_change(root, &folder_path, &prefix)?;
        save_code_state(root, &plan.state)?;
        marker_write(&folder_path, &prefix)?;
        for (file, rendered) in plan.documents { write_atomic(&file, &rendered)?; }
    }
    get_task_prefix(root, folder)
}

// Unified task documents
// ---------------------------------------------------------------------------
//
// Task documents deliberately live beside notes.  The explicit TOML
// discriminator is what keeps a task out of note indexing, links and
// flashcards; a filename or directory convention is not part of the format.

const TASK_KIND: &str = "task";

fn default_task_status() -> String {
    "planned".to_owned()
}

fn default_task_priority() -> String {
    "normal".to_owned()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    #[serde(default)]
    pub id: String,
    /// Stable UUID used by Selarite links. Unlike the local display ID, this
    /// survives edits and moves between sections/folders; recreated items get
    /// a new UUID so stale links cannot bind to them.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub uuid: String,
    pub title: String,
    #[serde(default = "default_task_status")]
    pub status: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub prerequisites: Vec<String>,
    /// Stable user-visible reference. Existing documents without this field
    /// receive one on their next mutation; it is retained across deletes.
    #[serde(default)]
    pub code: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    #[serde(default = "default_task_priority")]
    pub priority: String,
    /// External repository commit links, newest first.
    #[serde(default)]
    pub commits: Vec<TaskCommit>,
    /// Historical agent runs, keyed by stable run ID.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub runs: Vec<TaskRun>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskRun {
    pub run_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_output_tokens: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskCommit {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl Default for TaskItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            uuid: String::new(),
            title: String::new(),
            status: default_task_status(),
            tags: Vec::new(),
            prerequisites: Vec::new(),
            code: String::new(),
            aliases: Vec::new(),
            priority: default_task_priority(),
            commits: Vec::new(),
            runs: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSection {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub code: String,
    pub title: String,
    #[serde(default)]
    pub items: Vec<TaskItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskFileHeader {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    preserve_section_codes: bool,
    #[serde(default)]
    kind: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    type_discriminator: Option<String>,
    title: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sources: Vec<super::SourceEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    subtopics: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    created: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    updated: String,
    #[serde(default)]
    sections: Vec<TaskSection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    default_code_state: Option<DefaultCodeState>,
    #[serde(flatten)]
    extra: BTreeMap<String, toml::Value>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DefaultCodeState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    next_section: Option<u64>,
    #[serde(default)]
    next_items: BTreeMap<String, u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDocument {
    pub id: String,
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub sources: Vec<super::SourceEntry>,
    pub subtopics: Vec<String>,
    pub created: String,
    pub updated: String,
    pub revision: String,
    pub sections: Vec<TaskSection>,
    /// Markdown outside the task frontmatter. This is not interpreted by the
    /// storage layer and is retained byte-for-byte across metadata edits.
    pub body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDocumentSummary {
    pub id: String,
    pub path: String,
    pub title: String,
    pub revision: String,
    pub section_count: usize,
    pub item_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItemCodeMatch {
    pub document_path: String,
    pub item_id: String,
    pub section_id: String,
    pub code: String,
    pub title: String,
    pub document_title: String,
}

fn task_relative_path(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if path.as_os_str().is_empty()
        || path.components().any(|component| {
            let std::path::Component::Normal(name) = component else {
                return true;
            };
            let name = name.to_string_lossy();
            matches!(
                name.to_ascii_lowercase().as_str(),
                ".git" | ".selarite" | ".localnotes" | ".ds_store"
            )
        })
        || path
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
        || path
            .extension()
            .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
    {
        return Err("The task document path must be a Markdown file inside the library.".into());
    }
    Ok(path.to_owned())
}

fn checked_task_path(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut current = root.to_owned();
    for component in relative.components() {
        let std::path::Component::Normal(name) = component else {
            return Err("The task document path must stay inside the library.".into());
        };
        let lowered = name.to_string_lossy().to_ascii_lowercase();
        if matches!(
            lowered.as_str(),
            ".git" | ".selarite" | ".localnotes" | ".ds_store"
        ) {
            return Err("Task document paths cannot target Selarite or system folders.".into());
        }
        current.push(name);
        if let Ok(metadata) = fs::symlink_metadata(&current) {
            if metadata.file_type().is_symlink() {
                return Err("Task document paths cannot cross symbolic links.".into());
            }
        }
    }
    Ok(current)
}

fn task_body_and_header(content: &str) -> Result<(TaskFileHeader, &str), String> {
    let (opening, rest) = content
        .split_once('\n')
        .ok_or("Missing task frontmatter.")?;
    if opening.trim_end() != "+++" {
        return Err("Missing task frontmatter.".into());
    }
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "+++" {
            let header: TaskFileHeader = toml::from_str(&rest[..offset])
                .map_err(|error| format!("Invalid task frontmatter: {error}"))?;
            if header.kind != TASK_KIND && header.type_discriminator.as_deref() != Some(TASK_KIND) {
                return Err("This Markdown file is not a task document.".into());
            }
            return Ok((header, &rest[offset + line.len()..]));
        }
        offset += line.len();
    }
    Err("Unclosed task frontmatter.".into())
}

/// Fast, non-mutating discriminator used by tree/index/note walkers.
pub(super) fn is_task_document_source(content: &str) -> bool {
    task_body_and_header(content).is_ok()
}

/// A malformed task file must not be silently reclassified as a note. This is
/// intentionally a conservative check used only by discovery walkers: a
/// readable task still goes through the typed parser above.
pub(super) fn is_task_document_candidate_source(content: &str) -> bool {
    if !content.starts_with("+++\n") && !content.starts_with("+++\r\n") {
        return false;
    }
    let frontmatter = content
        .lines()
        .skip(1)
        .take_while(|line| line.trim_end() != "+++")
        .collect::<Vec<_>>();
    frontmatter.iter().any(|line| {
        let Some((key, value)) = line.split_once('=') else {
            return false;
        };
        let value = value.trim();
        matches!(key.trim(), "kind" | "type")
            && (value.starts_with("\"task\"") || value.starts_with("'task'"))
    })
}

pub(super) fn is_task_document_file(path: &Path) -> Result<bool, String> {
    if path
        .extension()
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
    {
        return Ok(false);
    }
    let metadata = fs::symlink_metadata(path).map_err(io_error)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Ok(false);
    }
    Ok(is_task_document_source(
        &fs::read_to_string(path).map_err(io_error)?,
    ))
}

fn normalize_task_item(item: &mut TaskItem) -> Result<(), String> {
    item.title = item.title.trim().to_owned();
    if item.title.is_empty() {
        return Err("Enter an item title.".into());
    }
    item.status = item.status.trim().to_owned();
    if item.status.is_empty() {
        return Err("Choose an item status.".into());
    }
    item.priority = item.priority.trim().to_ascii_lowercase();
    if item.priority.is_empty() {
        item.priority = default_task_priority();
    }
    if !matches!(item.priority.as_str(), "low" | "normal" | "high") {
        return Err(format!("Unknown task item priority: {}", item.priority));
    }
    let mut seen = HashSet::new();
    item.tags = item
        .tags
        .drain(..)
        .map(|tag| tag.trim().trim_start_matches('#').trim().to_owned())
        .filter(|tag| !tag.is_empty() && seen.insert(tag.to_lowercase()))
        .collect();
    seen.clear();
    item.prerequisites
        .retain(|id| !id.is_empty() && seen.insert(id.clone()));
    let mut aliases = HashSet::new();
    item.aliases = item.aliases.drain(..).map(|alias| alias.trim().to_owned())
        .filter(|alias| !alias.is_empty() && aliases.insert(alias.to_ascii_uppercase()))
        .collect();
    let mut commit_urls = HashSet::new();
    let mut commits = Vec::with_capacity(item.commits.len());
    for mut commit in item.commits.drain(..) {
        commit.url = commit.url.trim().to_owned();
        validate_commit_url(&commit.url)?;
        commit.message = commit
            .message
            .take()
            .map(|message| message.trim().to_owned())
            .filter(|message| !message.is_empty());
        if commit_urls.insert(commit.url.clone()) {
            commits.push(commit);
        }
    }
    item.commits = commits;
    Ok(())
}

fn assign_missing_item_uuids(header: &mut TaskFileHeader) -> Result<bool, String> {
    let mut seen = HashSet::new();
    for item in header.sections.iter().flat_map(|section| section.items.iter()) {
        if item.uuid.is_empty() { continue; }
        let uuid = Uuid::parse_str(&item.uuid)
            .map_err(|_| format!("Invalid task item UUID: {}", item.uuid))?;
        if !seen.insert(uuid) {
            return Err(format!("Duplicate task item UUID: {uuid}"));
        }
    }
    let mut changed = false;
    for item in header.sections.iter_mut().flat_map(|section| section.items.iter_mut()) {
        if item.uuid.is_empty() {
            let mut uuid = Uuid::new_v4();
            while !seen.insert(uuid) { uuid = Uuid::new_v4(); }
            item.uuid = uuid.to_string();
            changed = true;
        }
    }
    Ok(changed)
}

pub(super) fn validate_commit_url(value: &str) -> Result<(), String> {
    let parsed = reqwest::Url::parse(value)
        .map_err(|_| "Commit URL must be a valid HTTP(S) URL.".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none_or(str::is_empty)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Commit URL must be a valid HTTP(S) URL without credentials.".into());
    }
    let segments = parsed
        .path_segments()
        .map(|segments| segments.filter(|segment| !segment.is_empty()).collect::<Vec<_>>())
        .unwrap_or_default();
    let marker = segments.iter().rposition(|segment| {
        segment.eq_ignore_ascii_case("commit") || segment.eq_ignore_ascii_case("commits")
    });
    let Some(marker) = marker else {
        return Err("Commit URL must identify a commit using /commit/<id>, /commits/<id>, or /-/commit/<id>.".into());
    };
    let Some(id) = segments.get(marker + 1) else {
        return Err("Commit URL must include a commit identifier after its commit path.".into());
    };
    if segments.len() != marker + 2
        || !(7..=64).contains(&id.len())
        || !id.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Commit URL must include a valid commit identifier.".into());
    }
    Ok(())
}

pub(super) fn validate_external_url(value: &str) -> Result<(), String> {
    let parsed = reqwest::Url::parse(value).map_err(|_| "Source URL must be a valid HTTP(S) URL.".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none_or(str::is_empty) || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Source URL must be a valid HTTP(S) URL without credentials.".into());
    }
    Ok(())
}

fn next_local_id(prefix: &str, used: &HashSet<String>) -> String {
    let mut number = 1u32;
    loop {
        let candidate = format!("{prefix}{number:02}");
        if !used.contains(&candidate) {
            return candidate;
        }
        number = number.saturating_add(1);
    }
}

fn normalize_task_document(header: &mut TaskFileHeader, generate_ids: bool) -> Result<(), String> {
    header.title = header.title.trim().to_owned();
    if header.title.is_empty() {
        return Err("Enter a task document title.".into());
    }
    let mut sections = HashSet::new();
    // Reserve IDs already present anywhere in the document before assigning
    // IDs to blank items. Otherwise a blank item in an earlier section can be
    // given I01 before a later section's existing I01 is inspected.
    let mut reserved_item_ids = header
        .sections
        .iter()
        .flat_map(|section| section.items.iter())
        .filter(|item| !item.id.is_empty())
        .map(|item| item.id.clone())
        .collect::<HashSet<_>>();
    let mut items = HashSet::new();
    for section in &mut header.sections {
        section.title = section.title.trim().to_owned();
        if section.title.is_empty() {
            return Err("Section titles cannot be empty.".into());
        }
        if section.id.is_empty() {
            if generate_ids {
                section.id = next_local_id("S", &sections);
            } else {
                return Err("Task sections must have local IDs.".into());
            }
        }
        if !sections.insert(section.id.clone()) {
            return Err("Task section IDs must be unique within a document.".into());
        }
        for item in &mut section.items {
            if item.id.is_empty() {
                if generate_ids {
                    item.id = next_local_id("I", &reserved_item_ids);
                    reserved_item_ids.insert(item.id.clone());
                } else {
                    return Err("Task items must have local IDs.".into());
                }
            }
            if !items.insert(item.id.clone()) {
                return Err("Task item IDs must be unique within a document.".into());
            }
            normalize_task_item(item)?;
            if !matches!(
                item.status.as_str(),
                "discussion" | "planned" | "active" | "done"
            ) {
                return Err(format!("Unknown task item status: {}", item.status));
            }
        }
    }
    for section in &header.sections {
        for item in &section.items {
            if item.prerequisites.iter().any(|id| id == &item.id) {
                return Err("An item cannot be its own prerequisite.".into());
            }
            if item.prerequisites.iter().any(|id| !items.contains(id)) {
                return Err("A prerequisite must refer to an item in this document.".into());
            }
        }
    }
    let mut state = HashMap::new();
    fn visit(
        id: &str,
        by_id: &HashMap<&str, &TaskItem>,
        state: &mut HashMap<String, bool>,
    ) -> Result<(), String> {
        if state.get(id).copied() == Some(true) {
            return Err("Task prerequisites cannot contain a cycle.".into());
        }
        if state.get(id).copied() == Some(false) {
            return Ok(());
        }
        state.insert(id.to_owned(), true);
        if let Some(item) = by_id.get(id) {
            for prerequisite in &item.prerequisites {
                visit(prerequisite, by_id, state)?;
            }
        }
        state.insert(id.to_owned(), false);
        Ok(())
    }
    let by_id = header
        .sections
        .iter()
        .flat_map(|section| section.items.iter())
        .map(|item| (item.id.as_str(), item))
        .collect::<HashMap<_, _>>();
    for id in by_id.keys() {
        visit(id, &by_id, &mut state)?;
    }
    Ok(())
}

fn section_number(section: &TaskSection, fallback: usize) -> usize {
    section
        .code
        .strip_prefix('P')
        .and_then(|value| value.parse::<usize>().ok())
        .or_else(|| {
            section
                .id
                .strip_prefix('S')
                .and_then(|value| value.parse::<usize>().ok())
        })
        .filter(|number| *number > 0)
        .unwrap_or(fallback + 1)
}

fn public_code_serial(code: &str, section_code: &str) -> Option<u64> {
    let (prefix, serial) = code.trim().split_once('-')?;
    if !prefix.eq_ignore_ascii_case(section_code) {
        return None;
    }
    let serial = serial.parse::<u64>().ok()?;
    (serial > 0).then_some(serial)
}

fn canonical_public_code(section_code: &str, serial: u64) -> String {
    format!("{section_code}-{serial:03}")
}

fn valid_public_code(value: &str) -> Option<(String, u64)> {
    let (section, serial) = value.trim().split_once('-')?;
    if section.is_empty()
        || !section.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_alphabetic() || (index > 0 && byte.is_ascii_digit())
        })
    {
        return None;
    }
    let serial = serial.parse::<u64>().ok().filter(|serial| *serial > 0)?;
    Some((section.to_ascii_uppercase(), serial))
}

fn codes_equal(left: &str, right: &str) -> bool {
    match (valid_public_code(left), valid_public_code(right)) {
        (Some((left_section, left_serial)), Some((right_section, right_serial))) => {
            left_section == right_section && left_serial == right_serial
        }
        _ => false,
    }
}

/// Match a complete current code or an explicit historic alias. Project
/// prefixes are part of the identity: RC32-001 must never resolve ZZ32-001.
fn task_code_matches(query: &str, item: &TaskItem, _section: &TaskSection, allow_id: bool) -> bool {
    let query = query.trim();
    if query.is_empty() {
        return false;
    }
    (allow_id && item.id.eq_ignore_ascii_case(query))
        || codes_equal(query, &item.code)
        || item.aliases.iter().any(|alias| codes_equal(query, alias))
}

fn assign_missing_codes(header: &mut TaskFileHeader) {
    let mut section_numbers = HashSet::new();
    let mut next_section = header.default_code_state.as_ref().and_then(|state| state.next_section).unwrap_or(1) as usize;
    for (index, section) in header.sections.iter_mut().enumerate() {
        if !section.code.is_empty() && prefixed_section_number(&section.code, "P").is_none() { continue; }
        let candidate = if !section.code.is_empty()
            || (header.default_code_state.is_none() && !section.id.is_empty())
        {
            section_number(section, index)
        } else {
            0
        };
        let number = if candidate > 0 && section_numbers.insert(candidate) {
            candidate
        } else {
            while section_numbers.contains(&next_section) {
                next_section = next_section.checked_add(1).unwrap_or(1);
            }
            section_numbers.insert(next_section);
            next_section
        };
        section.code = format!("P{number}");
        next_section = next_section.max(number.saturating_add(1));
    }
    for section in &mut header.sections {
        if prefixed_section_number(&section.code, "P").is_none() { continue; }
        let mut used = HashSet::new();
        let mut next = header.default_code_state.as_ref()
            .and_then(|state| state.next_items.get(&section.code).copied())
            .unwrap_or(1);
        let aliases = section.items.iter().flat_map(|item| item.aliases.iter()).cloned().collect::<Vec<_>>();
        for item in &mut section.items {
            let valid = public_code_serial(&item.code, section.code.as_str())
                .filter(|serial| used.insert(*serial))
                .is_some();
            if !valid {
                item.code.clear();
            } else if let Some(serial) = public_code_serial(&item.code, section.code.as_str()) {
                // Normalize legacy padded codes (for example P5-00001) in
                // API reads and on the next mutation without changing the
                // underlying serial or stable item ID.
                item.code = canonical_public_code(&section.code, serial);
            }
        }
        next = next.max(used.iter().copied().max().and_then(|value| value.checked_add(1)).unwrap_or(1));
        for item in &mut section.items {
            if item.code.is_empty() {
                while used.contains(&next) || aliases.iter().any(|alias| public_code_serial(alias, &section.code) == Some(next)) {
                    next = next.checked_add(1).unwrap_or(1);
                }
                item.code = canonical_public_code(&section.code, next);
                used.insert(next);
                next = next.checked_add(1).unwrap_or(1);
            }
        }
        if !section.items.is_empty() {
            header.default_code_state.get_or_insert_with(DefaultCodeState::default).next_items.insert(section.code.clone(), next);
        }
    }
    header.default_code_state.get_or_insert_with(DefaultCodeState::default).next_section = Some(next_section as u64);
}

fn prefixed_section_number(code: &str, prefix: &str) -> Option<u64> {
    let value = code.trim().to_ascii_uppercase();
    let suffix = value.strip_prefix(prefix)?;
    suffix.parse::<u64>().ok().filter(|value| *value > 0)
}

fn prefixed_item_numbers(code: &str, prefix: &str) -> Option<(u64, u64)> {
    let mut parts = code.trim().split('-');
    if let Some(section) = parts.next() {
        if section.to_ascii_uppercase().starts_with(prefix) {
            let section = section[prefix.len()..].parse().ok()?;
            let item = parts.next()?.parse().ok()?;
            if parts.next().is_none() && section > 0 && item > 0 { return Some((section, item)); }
        }
    }
    let (section, item) = code.trim().strip_prefix('P')?.split_once('-')?;
    Some((section.parse().ok()?, item.parse().ok()?))
}

fn section_code(prefix: &str, number: u64) -> String { format!("{prefix}{number}") }

fn canonical_item_code(section_code: &str, serial: u64) -> String {
    format!("{section_code}-{serial:03}")
}

fn canonicalize_project_header(header: &mut TaskFileHeader, prefix: &str, state: &mut TaskCodeState) -> Result<bool, String> {
    let mut changed = false;
    let mut used_sections = HashSet::new();
    let mut next_section = state.next_sections.get(prefix).copied().unwrap_or(1);
    for section in &mut header.sections {
        let candidate = prefixed_section_number(&section.code, prefix)
            .filter(|number| section.code.to_ascii_uppercase().starts_with(prefix) && used_sections.insert(*number));
        let number = if let Some(number) = candidate { number } else {
            while used_sections.contains(&next_section) { next_section = next_section.saturating_add(1); }
            used_sections.insert(next_section); let value = next_section; next_section = next_section.saturating_add(1); value
        };
        let canonical = section_code(prefix, number);
        if section.code != canonical { section.code = canonical; changed = true; }
        state.next_sections.insert(prefix.to_owned(), state.next_sections.get(prefix).copied().unwrap_or(1).max(number.saturating_add(1)));
    }
    let mut used_items = HashMap::<String, HashSet<u64>>::new();
    for section in &mut header.sections {
        let section_number = prefixed_section_number(&section.code, prefix).unwrap_or(1);
        let section_key = section_code(prefix, section_number);
        let mut next_item = state.next_items.get(&section_key).copied().unwrap_or(1);
        let section_used = used_items.entry(section_key.clone()).or_default();
        for item in &mut section.items {
            let old = item.code.clone();
            let candidate = prefixed_item_numbers(&old, prefix).filter(|(old_section, serial)| old.to_ascii_uppercase().starts_with(&section_key) && *old_section == section_number && section_used.insert(*serial));
            let serial = if let Some((_, serial)) = candidate { serial } else {
                while section_used.contains(&next_item) { next_item = next_item.saturating_add(1); }
                section_used.insert(next_item); let value = next_item; next_item = next_item.saturating_add(1); value
            };
            let canonical = canonical_item_code(&section_key, serial);
            if !old.is_empty() && old != canonical && !item.aliases.iter().any(|alias| alias.eq_ignore_ascii_case(&old)) { item.aliases.push(old); }
            if item.code != canonical { item.code = canonical; changed = true; }
            state.next_items.insert(section_key.clone(), state.next_items.get(&section_key).copied().unwrap_or(1).max(serial.saturating_add(1)));
        }
    }
    Ok(changed)
}

// A section owns its item namespace. After a cross-project file move, only
// newly created sections take their namespace from the destination folder.
fn allocate_after_move(header: &mut TaskFileHeader, prefix: &str, ledger: &mut TaskCodeState) -> Result<(), String> {
    let local = header.default_code_state.get_or_insert_with(DefaultCodeState::default);
    let next_section = if prefix == "P" {
        local.next_section.get_or_insert(1)
    } else {
        ledger.next_sections.entry(prefix.to_owned()).or_insert(1)
    };
    for section in &header.sections {
        if let Some(number) = prefixed_section_number(&section.code, prefix) {
            *next_section = (*next_section).max(number.saturating_add(1));
        }
    }
    for section in &mut header.sections {
        if section.code.is_empty() {
            section.code = section_code(prefix, *next_section);
            *next_section = next_section.checked_add(1).ok_or("No section codes remain.")?;
        }
        let next_item = if prefixed_section_number(&section.code, "P").is_some() {
            local.next_items.entry(section.code.clone()).or_insert(1)
        } else {
            ledger.next_items.entry(section.code.clone()).or_insert(1)
        };
        for item in &section.items {
            for code in std::iter::once(&item.code).chain(&item.aliases) {
                if let Some(serial) = public_code_serial(code, &section.code) {
                    *next_item = (*next_item).max(serial.saturating_add(1));
                }
            }
        }
        for item in &mut section.items {
            if item.code.is_empty() {
                item.code = canonical_item_code(&section.code, *next_item);
                *next_item = next_item.checked_add(1).ok_or("No item codes remain.")?;
            }
        }
    }
    Ok(())
}

fn insert_header_field(source: &str, field: &str) -> String {
    let opening = source.find('\n').unwrap() + 1;
    let newline = if source.starts_with("+++\r\n") { "\r\n" } else { "\n" };
    format!("{}{field}{newline}{}", &source[..opening], &source[opening..])
}

/// A legacy document gains only one top-level TOML field. In particular,
/// comments, unknown properties, line endings, and task history survive.
pub(super) fn document_identity(source: &str) -> Result<(String, String, Option<String>), String> {
    let (header, _) = task_body_and_header(source)?;
    if let Some(id) = header.id {
        let id = Uuid::parse_str(&id).map_err(|_| "Invalid task document UUID.")?;
        return Ok((id.to_string(), header.title, None));
    }
    let id = Uuid::new_v4().to_string();
    let updated = insert_header_field(source, &format!("id = \"{id}\""));
    Ok((id, header.title, Some(updated)))
}

pub(super) fn prepare_move(root: &Path, source: &Path, target: &Path, text: &str) -> Result<String, String> {
    let (_, _, updated) = document_identity(text)?;
    let text = updated.unwrap_or_else(|| text.to_owned());
    let (mut header, body) = task_body_and_header(&text)?;
    let old_prefix = effective_prefix(root, source.parent().unwrap_or(root))?.1;
    let new_prefix = effective_prefix(root, target.parent().unwrap_or(root))?.1;
    if old_prefix == new_prefix || header.preserve_section_codes {
        return Ok(text);
    }
    if header.sections.iter().any(|s| s.code.is_empty() || s.items.iter().any(|i| i.code.is_empty())) {
        // Pre-code legacy files display implicit P codes. Freeze those visible
        // identifiers before changing the folder used to allocate new codes.
        assign_missing_codes(&mut header);
        header.preserve_section_codes = true;
        return render_task_document(&header, body);
    }
    Ok(insert_header_field(&text, "preserveSectionCodes = true"))
}

fn task_document_from_source(relative: &Path, source: &str) -> Result<TaskDocument, String> {
    let (mut header, body) = task_body_and_header(source)?;
    normalize_task_document(&mut header, false)?;
    assign_missing_codes(&mut header);
    Ok(TaskDocument {
        id: header.id.unwrap_or_default(),
        path: relative.to_string_lossy().into_owned(),
        title: header.title,
        tags: header.tags,
        sources: header.sources,
        subtopics: header.subtopics,
        created: header.created,
        updated: header.updated,
        revision: revision(source),
        sections: header.sections,
        body: body.to_owned(),
    })
}

pub(super) fn parse_task_document_for_search(
    relative: &Path,
    source: &str,
) -> Result<TaskDocument, String> {
    task_document_from_source(relative, source)
}

pub(super) fn task_code_matches_for_search(
    query: &str,
    item: &TaskItem,
    section: &TaskSection,
) -> bool {
    task_code_matches(query, item, section, false)
}

fn task_document_from_header(relative: &Path, source: &str, mut header: TaskFileHeader, body: &str) -> Result<TaskDocument, String> {
    normalize_task_document(&mut header, false)?;
    Ok(TaskDocument { id: header.id.unwrap_or_default(), path: relative.to_string_lossy().into_owned(), title: header.title, tags: header.tags, sources: header.sources, subtopics: header.subtopics, created: header.created, updated: header.updated, revision: revision(source), sections: header.sections, body: body.to_owned() })
}

fn render_task_document(header: &TaskFileHeader, body: &str) -> Result<String, String> {
    let fields = toml::to_string_pretty(header)
        .map_err(|error| format!("Could not encode task document: {error}"))?;
    Ok(format!("+++\n{fields}+++\n{body}"))
}

// The caller holds the library marker lock throughout legacy ID assignment.
fn read_identified_task(file: &Path) -> Result<String, String> {
    let source = fs::read_to_string(file).map_err(io_error)?;
    let (_, _, replacement) = document_identity(&source)?;
    let mut updated = replacement.unwrap_or_else(|| source.clone());
    let (mut header, body) = task_body_and_header(&updated)?;
    if assign_missing_item_uuids(&mut header)? {
        let uuids = header.sections.iter().flat_map(|section| section.items.iter())
            .map(|item| (item.id.clone(), item.uuid.clone())).collect::<HashMap<_, _>>();
        let candidate = insert_item_uuids(&updated, &uuids)?;
        let verified = task_body_and_header(&candidate).ok().is_some_and(|(candidate_header, _)| {
            candidate_header.sections.iter().flat_map(|section| section.items.iter())
                .all(|item| uuids.get(&item.id).is_none_or(|uuid| item.uuid == *uuid))
        });
        updated = if verified { candidate } else { render_task_document(&header, body)? };
    }
    if updated != source { write_atomic(file, &updated)?; }
    Ok(updated)
}

fn insert_item_uuids(source: &str, uuids: &HashMap<String, String>) -> Result<String, String> {
    let (opening, rest) = source.split_once('\n').ok_or("Missing task frontmatter.")?;
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "+++" {
            let mut document = rest[..offset].parse::<toml_edit::DocumentMut>()
                .map_err(|error| format!("Invalid task frontmatter: {error}"))?;
            if let Some(sections) = document.get_mut("sections").and_then(|item| item.as_array_mut()) {
                for section in sections.iter_mut().filter_map(|item| item.as_inline_table_mut()) {
                    if let Some(items) = section.get_mut("items").and_then(|item| item.as_array_mut()) {
                        for item in items.iter_mut().filter_map(|item| item.as_inline_table_mut()) {
                            let Some(id) = item.get("id").and_then(|value| value.as_str()) else { continue; };
                            if let Some(uuid) = uuids.get(id) { item.insert("uuid", toml_edit::Value::from(uuid.clone())); }
                        }
                    }
                }
            } else if let Some(sections) = document.get_mut("sections").and_then(|item| item.as_array_of_tables_mut()) {
                for section in sections.iter_mut() {
                    if let Some(items) = section.get_mut("items").and_then(|item| item.as_array_mut()) {
                        for item in items.iter_mut().filter_map(|item| item.as_inline_table_mut()) {
                            let Some(id) = item.get("id").and_then(|value| value.as_str()) else { continue; };
                            if let Some(uuid) = uuids.get(id) { item.insert("uuid", toml_edit::Value::from(uuid.clone())); }
                        }
                    } else if let Some(items) = section.get_mut("items").and_then(|item| item.as_array_of_tables_mut()) {
                        for item in items.iter_mut() {
                            let Some(id) = item.get("id").and_then(|value| value.as_str()) else { continue; };
                            if let Some(uuid) = uuids.get(id) { item["uuid"] = toml_edit::value(uuid.clone()); }
                        }
                    }
                }
            }
            let newline = if source.starts_with("+++\r\n") { "\r\n" } else { "\n" };
            return Ok(format!("{opening}{newline}{document}{line}{}", &rest[offset + line.len()..]));
        }
        offset += line.len();
    }
    Err("Unclosed task frontmatter.".into())
}

fn load_task_document(root: &Path, path: &str) -> Result<(PathBuf, TaskDocument, String), String> {
    let relative = task_relative_path(path)?;
    let file = checked_task_path(root, &relative)?;
    if !regular_file(&file)? {
        return Err("This task document no longer exists.".into());
    }
    let source = read_identified_task(&file)?;
    let document = {
        let (header, body) = task_body_and_header(&source)?;
        let folder = file.parent().unwrap_or(root);
        let (_, prefix) = effective_prefix(root, folder)?;
        if prefix == "P" {
            task_document_from_source(&relative, &source)?
        } else {
            // Reads preserve the stored code. Legacy P codes are materialized
            // only by an explicit prefix migration or the next mutation.
            task_document_from_header(&relative, &source, header, body)?
        }
    };
    Ok((file, document, source))
}

pub(super) fn with_task_lock(root: &Path) -> Result<File, String> {
    let marker = library_marker(root)?;
    marker.lock().map_err(io_error)?;
    crate::documents::recover(root)?;
    Ok(marker)
}

fn task_root_from_path(path: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(path);
    if inspect_library_path(&root)?.kind != "valid" {
        return Err("This is not a Selarite library.".into());
    }
    Ok(root)
}

fn collect_task_documents(
    root: &Path,
    current: &Path,
    output: &mut Vec<TaskDocumentSummary>,
) -> Result<(), String> {
    for entry in fs::read_dir(current).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE || name == TASK_PREFIX_MARKER {
            continue;
        }
        let file_type = entry.file_type().map_err(io_error)?;
        if file_type.is_dir() {
            collect_task_documents(root, &path, output)?;
        } else if file_type.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            && is_task_document_file(&path)?
        {
            let relative = path.strip_prefix(root).unwrap_or(&path);
            let source = read_identified_task(&path)?;
            let document = task_document_from_source(relative, &source)?;
            output.push(TaskDocumentSummary {
                id: document.id,
                path: document.path,
                title: document.title,
                revision: document.revision,
                section_count: document.sections.len(),
                item_count: document
                    .sections
                    .iter()
                    .map(|section| section.items.len())
                    .sum(),
            });
        }
    }
    Ok(())
}

fn collect_task_document_paths(current: &Path, output: &mut Vec<PathBuf>) -> Result<(), String> {
    for entry in fs::read_dir(current).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE || name == TASK_PREFIX_MARKER { continue; }
        let file_type = entry.file_type().map_err(io_error)?;
        if file_type.is_dir() { collect_task_document_paths(&path, output)?; }
        else if file_type.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")) && is_task_document_file(&path)? { output.push(path); }
    }
    Ok(())
}

pub(super) fn list_documents(root: &Path) -> Result<Vec<TaskDocumentSummary>, String> {
    let _marker = with_task_lock(root)?;
    let mut result = Vec::new();
    collect_task_documents(root, root, &mut result)?;
    result.sort_by(|left, right| left.path.to_lowercase().cmp(&right.path.to_lowercase()));
    Ok(result)
}

pub(super) fn get_document(root: &Path, path: &str) -> Result<TaskDocument, String> {
    let _marker = with_task_lock(root)?;
    Ok(load_task_document(root, path)?.1)
}

/// Resolve a document UUID without walking through the public list operation.
/// The initial raw scan is read-only, so a link lookup never migrates every
/// task in the library; only the matched document is then loaded under the
/// existing marker lock.
pub(super) fn get_document_by_uuid(root: &Path, uuid: Uuid) -> Result<TaskDocument, String> {
    let _marker = with_task_lock(root)?;
    let mut paths = Vec::new();
    collect_task_document_paths(root, &mut paths)?;
    let mut matches = Vec::new();
    for path in paths {
        let source = fs::read_to_string(&path).map_err(io_error)?;
        let Ok((header, _)) = task_body_and_header(&source) else { continue; };
        if header.id.as_deref().is_some_and(|value| Uuid::parse_str(value).ok() == Some(uuid)) {
            matches.push(path);
        }
    }
    match matches.as_slice() {
        [path] => {
            let relative = path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned();
            Ok(load_task_document(root, &relative)?.1)
        }
        [] => Err("Unknown or deleted task document UUID.".into()),
        _ => Err("Task document UUID is ambiguous in this library.".into()),
    }
}

pub(super) fn find_items_by_code(
    root: &Path,
    code: &str,
) -> Result<Vec<TaskItemCodeMatch>, String> {
    let _marker = with_task_lock(root)?;
    let mut paths = Vec::new();
    collect_task_document_paths(root, &mut paths)?;
    let mut matches = Vec::new();
    for path in paths {
        let relative = path.strip_prefix(root).unwrap_or(&path);
        let document = load_task_document(root, &relative.to_string_lossy())?.1;
        for section in &document.sections {
            for item in &section.items {
                if task_code_matches(code, item, section, false) {
                    matches.push(TaskItemCodeMatch {
                        document_path: document.path.clone(),
                        item_id: item.id.clone(),
                        section_id: section.id.clone(),
                        code: item.code.clone(),
                        title: item.title.clone(),
                        document_title: document.title.clone(),
                    });
                }
            }
        }
    }
    matches.sort_by(|left, right| {
        left.document_path
            .to_ascii_lowercase()
            .cmp(&right.document_path.to_ascii_lowercase())
            .then_with(|| left.code.to_ascii_lowercase().cmp(&right.code.to_ascii_lowercase()))
            .then_with(|| left.item_id.cmp(&right.item_id))
    });
    Ok(matches)
}

pub(super) fn resolve_section_reference(
    document: &TaskDocument,
    reference: &str,
) -> Result<String, String> {
    if let Some(section) = document
        .sections
        .iter()
        .find(|section| section.id == reference)
    {
        return Ok(section.id.clone());
    }
    if let Some(section) = document
        .sections
        .iter()
        .find(|section| section.code.eq_ignore_ascii_case(reference.trim()))
    {
        return Ok(section.id.clone());
    }
    if let Some(index) = reference
        .trim()
        .strip_prefix('P')
        .or_else(|| reference.trim().strip_prefix('p'))
        .and_then(|value| value.parse::<usize>().ok())
    {
        if let Some(section) =
            document
                .sections
                .iter()
                .enumerate()
                .find_map(|(position, section)| {
                    (section_number(section, position) == index).then_some(section)
                })
        {
            return Ok(section.id.clone());
        }
    }
    Err(format!("Unknown task section: {reference}"))
}

pub(super) fn resolve_item_reference(
    document: &TaskDocument,
    reference: &str,
) -> Result<String, String> {
    let matches = document
        .sections
        .iter()
        .flat_map(|section| section.items.iter().map(move |item| (section, item)))
        .filter(|(section, item)| task_code_matches(reference, item, section, true))
        .map(|(_, item)| item.id.clone())
        .collect::<Vec<_>>();
    match matches.as_slice() {
        [id] => Ok(id.clone()),
        [] => Err(format!("Unknown task item: {reference}")),
        _ => Err(format!("Task item reference is ambiguous: {reference}")),
    }
}

pub(super) fn resolve_item_references(
    document: &TaskDocument,
    references: Vec<String>,
) -> Result<Vec<String>, String> {
    references
        .into_iter()
        .map(|reference| resolve_item_reference(document, &reference))
        .collect()
}

pub(super) fn create_document(
    root: &Path,
    parent_path: &str,
    title: &str,
) -> Result<TaskDocument, String> {
    let _marker = with_task_lock(root)?;
    let title = title.trim();
    if title.is_empty() {
        return Err("Enter a task document title.".into());
    }
    let name = super::safe_directory_name(title)?;
    let parent = if parent_path.trim().is_empty() {
        root.to_owned()
    } else {
        let relative = Path::new(parent_path);
        if relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
        {
            return Err("The task document folder must stay inside the library.".into());
        }
        checked_task_path(root, relative)?
    };
    if !parent.is_dir() {
        return Err("The selected task document folder no longer exists.".into());
    }
    let relative = parent
        .join(format!("{name}.md"))
        .strip_prefix(root)
        .unwrap()
        .to_owned();
    let file = checked_task_path(root, &relative)?;
    if file.exists() {
        return Err(
            "A note or task document with this title already exists in this folder.".into(),
        );
    }
    let timestamp = super::now()?;
    let header = TaskFileHeader {
        id: Some(Uuid::new_v4().to_string()),
        preserve_section_codes: false,
        kind: TASK_KIND.to_owned(),
        type_discriminator: None,
        title: title.to_owned(),
        tags: Vec::new(),
        sources: Vec::new(),
        subtopics: Vec::new(),
        created: timestamp.clone(),
        updated: timestamp,
        sections: Vec::new(),
        default_code_state: None,
        extra: BTreeMap::new(),
    };
    let source = render_task_document(&header, &format!("# {title}\n\n"))?;
    super::write_atomic_no_replace(&file, &source)?;
    task_document_from_source(&relative, &source)
}

fn update_document<F>(
    root: &Path,
    path: &str,
    expected_revision: Option<&str>,
    mutate: F,
) -> Result<TaskDocument, String>
where
    F: FnOnce(&mut TaskFileHeader, &mut String) -> Result<(), String>,
{
    let _marker = with_task_lock(root)?;
    let (file, old_document, source) = load_task_document(root, path)?;
    if expected_revision.is_some_and(|expected| expected != old_document.revision) {
        return Err("Task document changed. Refresh it before saving.".into());
    }
    let (mut header, body) = task_body_and_header(&source)?;
    let mut body = body.to_owned();
    let folder = file.parent().unwrap_or(root);
    let (_, prefix) = effective_prefix(root, folder)?;
    // Materialize compatibility codes before mutation so deleting or editing
    // an old document never silently renumbers surviving items.
    if prefix == "P" && !header.preserve_section_codes { assign_missing_codes(&mut header); }
    mutate(&mut header, &mut body)?;
    header.updated = super::now()?;
    header.kind = TASK_KIND.to_owned();
    normalize_task_document(&mut header, true)?;
    assign_missing_item_uuids(&mut header)?;
    if header.preserve_section_codes {
        let mut state = load_code_state(root)?;
        allocate_after_move(&mut header, &prefix, &mut state)?;
        save_code_state(root, &state)?;
    } else if prefix == "P" {
        assign_missing_codes(&mut header);
    } else {
        let mut state = load_code_state(root)?;
        canonicalize_project_header(&mut header, &prefix, &mut state)?;
        save_code_state(root, &state)?;
    }
    let rendered = render_task_document(&header, &body)?;
    write_atomic(&file, &rendered)?;
    Ok(load_task_document(root, path)?.1)
}

pub(super) fn add_section(
    root: &Path,
    path: &str,
    title: &str,
    expected_revision: Option<&str>,
) -> Result<TaskDocument, String> {
    let title = title.trim().to_owned();
    if title.is_empty() {
        return Err("Enter a section title.".into());
    }
    update_document(root, path, expected_revision, move |header, _| {
        header.sections.push(TaskSection {
            id: String::new(),
            code: String::new(),
            title,
            items: Vec::new(),
        });
        Ok(())
    })
}

pub(super) fn update_metadata(
    root: &Path,
    path: &str,
    tags: Vec<String>,
    sources: Vec<super::SourceEntry>,
    subtopics: Vec<String>,
    expected_revision: &str,
) -> Result<TaskDocument, String> {
    update_document(root, path, Some(expected_revision), move |header, _| {
        header.tags = tags;
        header.sources = sources;
        header.subtopics = subtopics;
        Ok(())
    })
}

pub(super) fn save_item(
    root: &Path,
    path: &str,
    section_id: &str,
    mut item: TaskItem,
    expected_revision: Option<&str>,
) -> Result<TaskDocument, String> {
    update_document(root, path, expected_revision, move |header, _| {
        normalize_task_item(&mut item)?;
        let section_index = header
            .sections
            .iter()
            .position(|section| section.id == section_id)
            .ok_or("This task section no longer exists.")?;
        if item.id.is_empty() {
            item.id = String::new();
            item.uuid.clear();
            item.code.clear();
            item.aliases.clear();
            // Runs belong to the stable item identity. A normal save that
            // creates an item must never fabricate history supplied by a
            // caller copying another item.
            item.runs.clear();
        } else {
            let existing_runs = header
                .sections
                .iter()
                .flat_map(|section| section.items.iter())
                .find(|existing| existing.id == item.id)
                .map(|existing| existing.runs.clone());
            let existing_uuid = header
                .sections
                .iter()
                .flat_map(|section| section.items.iter())
                .find(|existing| existing.id == item.id)
                .map(|existing| existing.uuid.clone())
                .unwrap_or_default();
            // Editing or moving an existing item carries its history forward;
            // the ordinary item-save payload cannot replace or clone it.
            item.runs = existing_runs.unwrap_or_default();
            item.uuid = existing_uuid;
            let old_section = header
                .sections
                .iter()
                .find(|section| section.items.iter().any(|existing| existing.id == item.id))
                .map(|section| section.id.as_str());
            if old_section != Some(section_id) {
                // A move gets a fresh serial in the destination section.
                if let Some(existing) = header.sections.iter().flat_map(|section| section.items.iter()).find(|existing| existing.id == item.id) {
                    if !existing.code.is_empty() && !item.aliases.iter().any(|alias| alias.eq_ignore_ascii_case(&existing.code)) {
                        item.aliases.push(existing.code.clone());
                    }
                    item.aliases.extend(existing.aliases.clone());
                }
                item.code.clear();
            } else {
                let existing = header
                    .sections
                    .iter()
                    .flat_map(|section| section.items.iter())
                    .find(|existing| existing.id == item.id)
                    .cloned();
                if let Some(existing) = existing {
                    item.code = existing.code;
                    item.aliases.extend(existing.aliases);
                } else { item.code.clear(); }
            }
            // Saving an existing item may move it between sections. Remove the
            // old occurrence before inserting the edited value in its target.
            for section in &mut header.sections {
                section
                    .items
                    .retain(|existing| existing.id != item.id || section.id == section_id);
            }
        }
        if let Some(existing) = header.sections[section_index]
            .items
            .iter_mut()
            .find(|existing| existing.id == item.id && !item.id.is_empty())
        {
            *existing = item;
        } else {
            header.sections[section_index].items.push(item);
        }
        Ok(())
    })
}

pub(super) fn attach_commit(
    root: &Path,
    path: &str,
    section_id: &str,
    item_id: &str,
    url: String,
    message: Option<String>,
    expected_revision: Option<&str>,
) -> Result<TaskDocument, String> {
    let url = url.trim().to_owned();
    validate_commit_url(&url)?;
    let message = message
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    update_document(root, path, expected_revision, move |header, _| {
        let item = header
            .sections
            .iter_mut()
            .find(|section| section.id == section_id)
            .and_then(|section| section.items.iter_mut().find(|item| item.id == item_id))
            .ok_or("This task item no longer exists.")?;
        if let Some(position) = item.commits.iter().position(|commit| commit.url == url) {
            let existing = item.commits.remove(position);
            item.commits.insert(
                0,
                TaskCommit {
                    url,
                    message: message.or(existing.message),
                },
            );
        } else {
            item.commits.insert(0, TaskCommit { url, message });
        }
        Ok(())
    })
}

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

fn validate_task_run(mut run: TaskRun) -> Result<TaskRun, String> {
    run.run_id = run.run_id.trim().to_owned();
    if run.run_id.is_empty() {
        return Err("Run ID cannot be empty.".into());
    }
    run.model = run
        .model
        .take()
        .map(|model| model.trim().to_owned())
        .filter(|model| !model.is_empty());
    if run.model.is_none()
        && run.duration_seconds.is_none()
        && run.total_tokens.is_none()
        && run.input_tokens.is_none()
        && run.cached_input_tokens.is_none()
        && run.cache_write_input_tokens.is_none()
        && run.output_tokens.is_none()
        && run.reasoning_output_tokens.is_none()
    {
        return Err("Provide a model, duration, or at least one token counter.".into());
    }
    for (name, value) in [
        ("duration", run.duration_seconds),
        ("total token", run.total_tokens),
        ("input token", run.input_tokens),
        ("cached input token", run.cached_input_tokens),
        ("cache-write input token", run.cache_write_input_tokens),
        ("output token", run.output_tokens),
        ("reasoning output token", run.reasoning_output_tokens),
    ] {
        if value.is_some_and(|value| value > MAX_SAFE_INTEGER) {
            return Err(format!("Run {name} value exceeds JavaScript's safe integer range."));
        }
    }
    Ok(run)
}

fn validate_task_run_breakdown(run: &TaskRun) -> Result<(), String> {
    let cached = run.cached_input_tokens.unwrap_or_default();
    let cache_write = run.cache_write_input_tokens.unwrap_or_default();
    if run
        .input_tokens
        .is_some_and(|input| cached.saturating_add(cache_write) > input)
    {
        return Err("Cache read and write tokens cannot exceed input tokens.".into());
    }
    if let (Some(output), Some(reasoning)) = (run.output_tokens, run.reasoning_output_tokens) {
        if reasoning > output {
            return Err("Reasoning output tokens cannot exceed output tokens.".into());
        }
    }
    if let (Some(input), Some(output)) = (run.input_tokens, run.output_tokens) {
        let total = input.saturating_add(output);
        if total > MAX_SAFE_INTEGER {
            return Err("Run total token value exceeds JavaScript's safe integer range.".into());
        }
        if run.total_tokens.is_some_and(|reported| reported != total) {
            return Err("Total tokens must equal input plus output tokens.".into());
        }
    }
    Ok(())
}

/// Record cumulative metrics for one agent run without replacing the rest of
/// the task item. References accept stable IDs, current codes, and aliases.
pub(super) fn record_task_run(
    root: &Path,
    path: &str,
    section_ref: &str,
    item_ref: &str,
    run: TaskRun,
    expected_revision: Option<&str>,
) -> Result<TaskDocument, String> {
    let run = validate_task_run(run)?;
    let document = get_document(root, path)?;
    let section_id = resolve_section_reference(&document, section_ref)?;
    let item_id = resolve_item_reference(&document, item_ref)?;
    update_document(root, path, expected_revision, move |header, _| {
        let item = header
            .sections
            .iter_mut()
            .find(|section| section.id == section_id)
            .and_then(|section| section.items.iter_mut().find(|item| item.id == item_id))
            .ok_or("This task item no longer exists.")?;
        if let Some(existing) = item
            .runs
            .iter_mut()
            .find(|existing| existing.run_id == run.run_id)
        {
            existing.model = run.model.or_else(|| existing.model.take());
            existing.duration_seconds = run.duration_seconds.or(existing.duration_seconds);
            existing.total_tokens = run.total_tokens.or(existing.total_tokens);
            existing.input_tokens = run.input_tokens.or(existing.input_tokens);
            existing.cached_input_tokens = run.cached_input_tokens.or(existing.cached_input_tokens);
            existing.cache_write_input_tokens = run.cache_write_input_tokens.or(existing.cache_write_input_tokens);
            existing.output_tokens = run.output_tokens.or(existing.output_tokens);
            existing.reasoning_output_tokens = run.reasoning_output_tokens.or(existing.reasoning_output_tokens);
            validate_task_run_breakdown(existing)?;
        } else {
            validate_task_run_breakdown(&run)?;
            item.runs.push(run);
        }
        Ok(())
    })
}

pub(super) fn delete_section(
    root: &Path,
    path: &str,
    section_id: &str,
    expected_revision: Option<&str>,
) -> Result<TaskDocument, String> {
    update_document(root, path, expected_revision, move |header, _| {
        let index = header
            .sections
            .iter()
            .position(|section| section.id == section_id)
            .ok_or("This task section no longer exists.")?;
        let removed = header.sections.remove(index);
        let removed_ids = removed
            .items
            .into_iter()
            .map(|item| item.id)
            .collect::<HashSet<_>>();
        for section in &mut header.sections {
            for item in &mut section.items {
                item.prerequisites.retain(|id| !removed_ids.contains(id));
            }
        }
        Ok(())
    })
}

pub(super) fn delete_item(
    root: &Path,
    path: &str,
    section_id: &str,
    item_id: &str,
    expected_revision: Option<&str>,
) -> Result<TaskDocument, String> {
    update_document(root, path, expected_revision, move |header, _| {
        let section = header
            .sections
            .iter_mut()
            .find(|section| section.id == section_id)
            .ok_or("This task section no longer exists.")?;
        let index = section
            .items
            .iter()
            .position(|item| item.id == item_id)
            .ok_or("This task item no longer exists.")?;
        section.items.remove(index);
        for section in &mut header.sections {
            for item in &mut section.items {
                item.prerequisites.retain(|id| id != item_id);
            }
        }
        Ok(())
    })
}

pub(super) fn rename_document(root: &Path, path: &str, name: &str) -> Result<String, String> {
    let _marker = with_task_lock(root)?;
    let (source, document, raw_source) = load_task_document(root, path)?;
    let name = super::safe_directory_name(name.trim())?;
    let target = source.parent().unwrap_or(root).join(format!("{name}.md"));
    let target_relative = target.strip_prefix(root).unwrap_or(&target).to_owned();
    let target = checked_task_path(root, &target_relative)?;
    if target != source && target.exists() {
        return Err("A note or task document with this name already exists in this folder.".into());
    }
    let (mut header, body) = task_body_and_header(&raw_source)?;
    header.title = name.to_owned();
    header.updated = super::now()?;
    let rendered = render_task_document(&header, body)?;
    if target != source {
        super::write_atomic_no_replace(&target, &rendered)?;
        if let Err(error) = fs::remove_file(&source) {
            let _ = fs::remove_file(&target);
            return Err(io_error(error));
        }
    } else if rendered != raw_source {
        write_atomic(&source, &rendered)?;
    }
    // Parse once to ensure a rename never leaves malformed task metadata.
    let _ = task_document_from_source(&target_relative, &rendered)?;
    let _ = document;
    Ok(target_relative.to_string_lossy().into_owned())
}

pub(super) fn delete_document(root: &Path, path: &str) -> Result<(), String> {
    let _marker = with_task_lock(root)?;
    let (file, _, _) = load_task_document(root, path)?;
    super::move_to_trash(&file)
}

#[tauri::command]
pub(super) fn list_task_documents(path: String) -> Result<Vec<TaskDocumentSummary>, String> {
    list_documents(&task_root_from_path(&path)?)
}

#[tauri::command]
pub(super) fn get_task_document(
    path: String,
    document_path: String,
) -> Result<TaskDocument, String> {
    get_document(&task_root_from_path(&path)?, &document_path)
}

#[tauri::command]
pub(super) fn find_task_items_by_code(
    path: String,
    code: String,
) -> Result<Vec<TaskItemCodeMatch>, String> {
    find_items_by_code(&task_root_from_path(&path)?, &code)
}

#[tauri::command]
pub(super) fn create_task_document(
    path: String,
    parent_path: String,
    title: String,
) -> Result<TaskDocument, String> {
    create_document(&task_root_from_path(&path)?, &parent_path, &title)
}

#[tauri::command]
pub(super) fn add_task_section(
    path: String,
    document_path: String,
    title: String,
    expected_revision: Option<String>,
) -> Result<TaskDocument, String> {
    add_section(
        &task_root_from_path(&path)?,
        &document_path,
        &title,
        expected_revision.as_deref(),
    )
}

#[tauri::command]
pub(super) fn save_task_item(
    path: String,
    document_path: String,
    section_id: String,
    item: TaskItem,
    expected_revision: Option<String>,
) -> Result<TaskDocument, String> {
    save_item(
        &task_root_from_path(&path)?,
        &document_path,
        &section_id,
        item,
        expected_revision.as_deref(),
    )
}

#[tauri::command]
pub(super) fn update_task_metadata(
    path: String,
    document_path: String,
    tags: Vec<String>,
    sources: Vec<super::SourceEntry>,
    subtopics: Vec<String>,
    expected_revision: String,
) -> Result<TaskDocument, String> {
    update_metadata(
        &task_root_from_path(&path)?,
        &document_path,
        tags,
        sources,
        subtopics,
        &expected_revision,
    )
}

#[tauri::command]
pub(super) fn delete_task_section(
    path: String,
    document_path: String,
    section_id: String,
    expected_revision: Option<String>,
) -> Result<TaskDocument, String> {
    delete_section(
        &task_root_from_path(&path)?,
        &document_path,
        &section_id,
        expected_revision.as_deref(),
    )
}

#[tauri::command]
pub(super) fn delete_task_item(
    path: String,
    document_path: String,
    section_id: String,
    item_id: String,
    expected_revision: Option<String>,
) -> Result<TaskDocument, String> {
    delete_item(
        &task_root_from_path(&path)?,
        &document_path,
        &section_id,
        &item_id,
        expected_revision.as_deref(),
    )
}

#[tauri::command]
pub(super) fn rename_task_document(
    path: String,
    document_path: String,
    name: String,
) -> Result<String, String> {
    rename_document(&task_root_from_path(&path)?, &document_path, &name)
}

#[tauri::command]
pub(super) fn delete_task_document(path: String, document_path: String) -> Result<(), String> {
    delete_document(&task_root_from_path(&path)?, &document_path)
}

#[tauri::command]
pub(super) fn get_folder_task_prefix(path: String, folder_path: String) -> Result<FolderTaskPrefix, String> {
    get_task_prefix(&task_root_from_path(&path)?, &folder_path)
}

#[tauri::command]
pub(super) fn set_folder_task_prefix(path: String, folder_path: String, prefix: String) -> Result<FolderTaskPrefix, String> {
    set_task_prefix(&task_root_from_path(&path)?, &folder_path, &prefix)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Library(PathBuf);
    impl Library {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("selarite-tasks-test-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            fs::write(root.join(MARKER_FILE), "").unwrap();
            Self(root)
        }
    }
    impl Drop for Library {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn task_metadata_keeps_legacy_body_and_rejects_a_stale_revision() {
        let lib = Library::new();
        let path = "Roadmap.md";
        let id = Uuid::new_v4();
        let note_id = Uuid::new_v4().to_string();
        let note_url = format!("selarite://note/{note_id}");
        let body = "\n# Roadmap\n\nExisting content.\n";
        fs::write(
            lib.0.join(path),
            format!("+++\nkind = \"task\"\nid = \"{id}\"\ntitle = \"Roadmap\"\nowner = \"team\"\n+++\n{body}"),
        )
        .unwrap();
        let old = get_document(&lib.0, path).unwrap();
        assert!(old.created.is_empty() && old.updated.is_empty());
        let latest = add_section(&lib.0, path, "Next", Some(&old.revision)).unwrap();
        assert!(update_metadata(&lib.0, path, vec![], vec![], vec![], &old.revision).is_err());
        let saved = update_metadata(
            &lib.0,
            path,
            vec!["policy".into()],
            vec![super::super::SourceEntry { title: "Tech Specs".into(), source: note_url.clone() }],
            vec![note_id.clone()],
            &latest.revision,
        )
        .unwrap();
        assert_eq!(saved.revision, get_document(&lib.0, path).unwrap().revision);
        assert_eq!(saved.id, id.to_string());
        assert_eq!(saved.body, body);
        assert_eq!(saved.sections[0].title, "Next");
        assert_eq!(saved.tags, ["policy"]);
        assert_eq!(saved.subtopics, [note_id]);
        assert_eq!(saved.sources[0].source, note_url);
        assert!(saved.created.is_empty() && !saved.updated.is_empty());
        assert!(fs::read_to_string(lib.0.join(path)).unwrap().contains("owner = \"team\""));
    }

    #[test]
    fn unified_document_roundtrip_preserves_body_and_revision_guard() {
        let lib = Library::new();
        let created = create_document(&lib.0, "", "Roadmap").unwrap();
        assert_eq!(created.path, "Roadmap.md");
        let section = add_section(&lib.0, &created.path, "Now", Some(&created.revision)).unwrap();
        let section_id = section.sections[0].id.clone();
        let item = save_item(
            &lib.0,
            &section.path,
            &section_id,
            TaskItem {
                title: "Ship it".into(),
                tags: vec![" #work ".into(), "work".into()],
                ..TaskItem::default()
            },
            Some(&section.revision),
        )
        .unwrap();
        let item_id = item.sections[0].items[0].id.clone();
        let file = lib.0.join(&item.path);
        let source = fs::read_to_string(&file).unwrap();
        let source = source.replacen("+++\n", "+++\nowner = 'me'\n", 1) + "\r\nBody\r\n";
        fs::write(&file, &source).unwrap();
        let fresh = get_document(&lib.0, &item.path).unwrap();
        assert_eq!(fresh.body, "# Roadmap\n\n\r\nBody\r\n");
        assert!(save_item(
            &lib.0,
            &item.path,
            &section_id,
            TaskItem {
                id: item_id.clone(),
                title: "Nope".into(),
                ..TaskItem::default()
            },
            Some(&item.revision)
        )
        .is_err());
        let updated = save_item(
            &lib.0,
            &item.path,
            &section_id,
            TaskItem {
                id: item_id,
                title: "Done".into(),
                ..TaskItem::default()
            },
            Some(&fresh.revision),
        )
        .unwrap();
        assert_eq!(updated.body, "# Roadmap\n\n\r\nBody\r\n");
        assert!(fs::read_to_string(&file)
            .unwrap()
            .contains("owner = \"me\""));
    }

    #[test]
    fn commit_links_are_validated_and_attached_newest_first_without_duplicates() {
        assert!(validate_commit_url("https://github.com/acme/commit-repo/commit/0123456#diff").is_ok());
        assert!(validate_commit_url("https://git.example.test/group/commit/-/commit/abcdef1234567890").is_ok());
        assert!(validate_commit_url("https://bitbucket.org/acme/repo/commits/0123456789abcdef").is_ok());
        assert!(validate_commit_url("https://github.com/acme/repo/commit/main").is_err());
        assert!(validate_commit_url("https://github.com/acme/repo/commit/0123456?diff=split#diff").is_ok());

        let lib = Library::new();
        let legacy = lib.0.join("Legacy.md");
        fs::write(
            &legacy,
            "+++\nkind = 'task'\ntitle = 'Legacy'\n[[sections]]\nid = 'S01'\ntitle = 'First'\n[[sections.items]]\nid = 'I01'\ntitle = 'One'\n+++\n# body\n",
        )
        .unwrap();
        let before = get_document(&lib.0, "Legacy.md").unwrap();
        assert!(before.sections[0].items[0].commits.is_empty());
        let updated = attach_commit(
            &lib.0,
            "Legacy.md",
            "S01",
            "I01",
            "https://github.com/acme/repo/commit/0123456".into(),
            Some("first".into()),
            Some(&before.revision),
        )
        .unwrap();
        let updated = attach_commit(
            &lib.0,
            "Legacy.md",
            "S01",
            "I01",
            "https://github.com/acme/repo/commit/abcdef1".into(),
            None,
            Some(&updated.revision),
        )
        .unwrap();
        let duplicate = attach_commit(
            &lib.0,
            "Legacy.md",
            "S01",
            "I01",
            "https://github.com/acme/repo/commit/0123456".into(),
            Some("updated".into()),
            Some(&updated.revision),
        )
        .unwrap();
        let commits = &duplicate.sections[0].items[0].commits;
        assert_eq!(commits.len(), 2);
        assert!(commits[0].url.ends_with("0123456"));
        assert_eq!(commits[0].message.as_deref(), Some("updated"));
        assert!(attach_commit(
            &lib.0,
            "Legacy.md",
            "S01",
            "I01",
            "https://github.com/acme/repo/commit/7654321".into(),
            None,
            Some(&updated.revision),
        )
        .is_err());
    }

    #[test]
    fn task_runs_upsert_by_id_preserve_omissions_and_survive_item_mutations() {
        let lib = Library::new();
        let created = create_document(&lib.0, "", "Runs").unwrap();
        let section = add_section(&lib.0, &created.path, "Now", Some(&created.revision)).unwrap();
        let section_id = section.sections[0].id.clone();
        let document = save_item(
            &lib.0,
            &section.path,
            &section_id,
            TaskItem { title: "Work".into(), ..Default::default() },
            Some(&section.revision),
        ).unwrap();
        let item = &document.sections[0].items[0];
        let item_id = item.id.clone();
        let item_code = item.code.clone();

        let document = record_task_run(
            &lib.0, &document.path, &section_id, &item_code,
            TaskRun {
                run_id: " run-1 ".into(),
                model: Some(" model-a ".into()),
                duration_seconds: Some(12),
                input_tokens: Some(100),
                cached_input_tokens: Some(80),
                cache_write_input_tokens: Some(5),
                output_tokens: Some(20),
                reasoning_output_tokens: Some(4),
                ..Default::default()
            },
            Some(&document.revision),
        ).unwrap();
        let conflicting_patch = record_task_run(
            &lib.0, &document.path, "P1", &item_id,
            TaskRun { run_id: "run-1".into(), cached_input_tokens: Some(96), ..Default::default() },
            Some(&document.revision),
        );
        assert!(conflicting_patch.is_err());
        let document = record_task_run(
            &lib.0, &document.path, "P1", &item_id,
            TaskRun { run_id: "run-1".into(), total_tokens: Some(120), ..Default::default() },
            Some(&document.revision),
        ).unwrap();
        let run = &document.sections[0].items[0].runs[0];
        assert_eq!(run.run_id, "run-1");
        assert_eq!(run.model.as_deref(), Some("model-a"));
        assert_eq!(run.duration_seconds, Some(12));
        assert_eq!(run.total_tokens, Some(120));
        assert_eq!(run.input_tokens, Some(100));
        assert_eq!(run.cached_input_tokens, Some(80));
        assert_eq!(run.cache_write_input_tokens, Some(5));
        assert_eq!(run.output_tokens, Some(20));
        assert_eq!(run.reasoning_output_tokens, Some(4));

        let edited = save_item(
            &lib.0, &document.path, &section_id,
            TaskItem {
                id: item_id.clone(), title: "Renamed".into(), status: "active".into(),
                runs: vec![TaskRun { run_id: "fabricated".into(), model: Some("bad".into()), duration_seconds: Some(1), ..Default::default() }],
                ..Default::default()
            },
            Some(&document.revision),
        ).unwrap();
        assert_eq!(edited.sections[0].items[0].runs, vec![run.clone()]);

        let committed = attach_commit(
            &lib.0, &edited.path, &section_id, &item_id,
            "https://github.com/acme/repo/commit/0123456".into(), None,
            Some(&edited.revision),
        ).unwrap();
        assert_eq!(committed.sections[0].items[0].runs, edited.sections[0].items[0].runs);
        let json = serde_json::to_value(&committed.sections[0].items[0].runs[0]).unwrap();
        assert_eq!(json["runId"], "run-1");
        assert_eq!(json["durationSeconds"], 12);
        assert_eq!(json["totalTokens"], 120);
    }

    #[test]
    fn task_runs_reject_invalid_or_unsafe_values() {
        let invalid = [
            TaskRun { run_id: " ".into(), model: Some("gpt".into()), ..Default::default() },
            TaskRun { run_id: "r".into(), ..Default::default() },
            TaskRun { run_id: "r".into(), duration_seconds: Some(MAX_SAFE_INTEGER + 1), ..Default::default() },
            TaskRun { run_id: "r".into(), input_tokens: Some(MAX_SAFE_INTEGER + 1), ..Default::default() },
        ];
        for run in invalid { assert!(validate_task_run(run).is_err()); }
    }

    #[test]
    fn generated_item_ids_reserve_existing_ids_in_later_sections() {
        let lib = Library::new();
        let created = create_document(&lib.0, "", "Roadmap").unwrap();
        let first = add_section(&lib.0, &created.path, "First", Some(&created.revision)).unwrap();
        let first_id = first.sections[0].id.clone();
        let second = add_section(&lib.0, &first.path, "Second", Some(&first.revision)).unwrap();
        let second_id = second.sections[1].id.clone();

        let later_item = save_item(
            &lib.0,
            &second.path,
            &second_id,
            TaskItem {
                title: "Later item".into(),
                ..TaskItem::default()
            },
            Some(&second.revision),
        )
        .unwrap();
        assert_eq!(later_item.sections[1].items[0].id, "I01");

        let earlier_item = save_item(
            &lib.0,
            &later_item.path,
            &first_id,
            TaskItem {
                title: "Earlier item".into(),
                ..TaskItem::default()
            },
            Some(&later_item.revision),
        )
        .unwrap();
        assert_eq!(earlier_item.sections[0].items[0].id, "I02");
    }

    #[test]
    fn codes_priorities_and_move_keep_dependencies_compatible() {
        let lib = Library::new();
        let created = create_document(&lib.0, "", "Roadmap").unwrap();
        let first = add_section(&lib.0, &created.path, "First", Some(&created.revision)).unwrap();
        let second = add_section(&lib.0, &first.path, "Second", Some(&first.revision)).unwrap();
        let first_id = second.sections[0].id.clone();
        let second_id = second.sections[1].id.clone();
        let with_item = save_item(
            &lib.0,
            &second.path,
            &first_id,
            TaskItem {
                title: "Blocker".into(),
                priority: "high".into(),
                ..Default::default()
            },
            Some(&second.revision),
        )
        .unwrap();
        let blocker = &with_item.sections[0].items[0];
        assert_eq!(blocker.code, "P1-001");
        assert_eq!(blocker.priority, "high");
        let dependent = save_item(
            &lib.0,
            &with_item.path,
            &second_id,
            TaskItem {
                title: "Dependent".into(),
                prerequisites: vec![blocker.id.clone()],
                ..Default::default()
            },
            Some(&with_item.revision),
        )
        .unwrap();
        let blocker = dependent.sections[0].items[0].clone();
        let moved = save_item(
            &lib.0,
            &with_item.path,
            &second_id,
            TaskItem {
                id: blocker.id.clone(),
                uuid: blocker.uuid.clone(),
                title: blocker.title.clone(),
                status: blocker.status.clone(),
                tags: blocker.tags.clone(),
                prerequisites: Vec::new(),
                code: String::new(),
                aliases: blocker.aliases.clone(),
                priority: blocker.priority.clone(),
                commits: blocker.commits.clone(),
                runs: blocker.runs.clone(),
            },
            Some(&dependent.revision),
        )
        .unwrap();
        assert_eq!(moved.sections[1].items[1].code, "P2-002");
        assert_eq!(moved.sections[1].items[0].prerequisites, vec![blocker.id]);

        let legacy = lib.0.join("Legacy.md");
        fs::write(&legacy, "+++\nkind = 'task'\ntitle = 'Legacy'\n[[sections]]\nid = 'S01'\ntitle = 'First'\n[[sections.items]]\nid = 'I01'\ntitle = 'One'\n[[sections.items]]\nid = 'I02'\ntitle = 'Two'\n+++\n# body\n").unwrap();
        let legacy_doc = get_document(&lib.0, "Legacy.md").unwrap();
        assert_eq!(legacy_doc.sections[0].items[0].code, "P1-001");
        assert_eq!(legacy_doc.sections[0].items[1].code, "P1-002");
        assert_eq!(
            resolve_item_reference(&legacy_doc, "P1-00001").unwrap(),
            "I01"
        );
        let after_delete = delete_item(
            &lib.0,
            "Legacy.md",
            "S01",
            "I01",
            Some(&legacy_doc.revision),
        )
        .unwrap();
        assert_eq!(after_delete.sections[0].items[0].code, "P1-002");
    }

    #[test]
    fn public_codes_keep_large_serials_untruncated() {
        let mut header = TaskFileHeader {
            id: None,
            preserve_section_codes: false,
            kind: TASK_KIND.into(),
            type_discriminator: None,
            title: "Large".into(),
            tags: Vec::new(),
            sources: Vec::new(),
            subtopics: Vec::new(),
            created: String::new(),
            updated: String::new(),
            sections: vec![TaskSection {
                id: "S05".into(),
                code: "P5".into(),
                title: "Phase".into(),
                items: vec![TaskItem {
                    id: "I01".into(),
                    title: "Item".into(),
                    code: "P5-1000".into(),
                    ..Default::default()
                }],
            }],
            default_code_state: None,
            extra: BTreeMap::new(),
        };
        assign_missing_codes(&mut header);
        assert_eq!(header.sections[0].items[0].code, "P5-1000");
        assert!(codes_equal("P5-001000", "P5-1000"));
    }

    #[test]
    fn configured_prefix_allocates_across_documents_and_keeps_alias_on_move() {
        let lib = Library::new();
        fs::create_dir(lib.0.join(SELARITE_DIRECTORY)).unwrap();
        fs::create_dir(lib.0.join("Plans")).unwrap();
        let configured = set_task_prefix(&lib.0, "Plans", "RC").unwrap();
        assert_eq!(configured.prefix.as_deref(), Some("RC"));
        assert_eq!(configured.effective_prefix, "RC");
        let first = create_document(&lib.0, "Plans", "One").unwrap();
        let first = add_section(&lib.0, &first.path, "Now", Some(&first.revision)).unwrap();
        let first_id = first.sections[0].id.clone();
        let first = save_item(&lib.0, &first.path, &first_id, TaskItem { title: "A".into(), ..Default::default() }, Some(&first.revision)).unwrap();
        assert_eq!(first.sections[0].code, "RC1");
        assert_eq!(first.sections[0].items[0].code, "RC1-001");
        let second = create_document(&lib.0, "Plans", "Two").unwrap();
        let second = add_section(&lib.0, &second.path, "Later", Some(&second.revision)).unwrap();
        assert_eq!(second.sections[0].code, "RC2");
        let second_id = second.sections[0].id.clone();
        let second = save_item(&lib.0, &second.path, &second_id, TaskItem { title: "B".into(), ..Default::default() }, Some(&second.revision)).unwrap();
        assert_eq!(second.sections[0].items[0].code, "RC2-001");
        let second_section = add_section(&lib.0, &first.path, "Later", Some(&first.revision)).unwrap();
        let target_id = second_section.sections[1].id.clone();
        let moved = save_item(&lib.0, &first.path, &target_id, TaskItem { id: first.sections[0].items[0].id.clone(), title: "A".into(), ..Default::default() }, Some(&second_section.revision)).unwrap();
        assert_eq!(moved.sections[1].items[0].code, "RC3-001");
        assert!(Uuid::parse_str(&first.sections[0].items[0].uuid).is_ok());
        assert_eq!(moved.sections[1].items[0].uuid, first.sections[0].items[0].uuid);
        assert!(moved.sections[1].items[0].aliases.iter().any(|alias| alias == "RC1-001"));
        assert_eq!(resolve_item_reference(&moved, "RC1-001").unwrap(), moved.sections[1].items[0].id);
    }

    #[test]
    fn prefixed_sections_keep_codes_on_unrelated_mutation() {
        let lib = Library::new();
        fs::create_dir(lib.0.join(SELARITE_DIRECTORY)).unwrap();
        fs::create_dir(lib.0.join("Plans")).unwrap();
        set_task_prefix(&lib.0, "Plans", "PR").unwrap();
        let created = create_document(&lib.0, "Plans", "Stable").unwrap();
        let first = add_section(&lib.0, &created.path, "One", Some(&created.revision)).unwrap();
        let second = add_section(&lib.0, &first.path, "Two", Some(&first.revision)).unwrap();
        let codes = second.sections.iter().map(|section| section.code.clone()).collect::<Vec<_>>();
        let updated = save_item(&lib.0, &second.path, &second.sections[0].id, TaskItem { title: "Item".into(), status: "active".into(), ..Default::default() }, Some(&second.revision)).unwrap();
        assert_eq!(updated.sections.iter().map(|section| section.code.clone()).collect::<Vec<_>>(), codes);
    }

    #[test]
    fn invalid_code_does_not_match_global_lookup_and_default_high_water_survives_delete() {
        let section = TaskSection { id: "S01".into(), code: "P1".into(), title: "One".into(), items: Vec::new() };
        let item = TaskItem { id: "I01".into(), title: "Blank".into(), ..Default::default() };
        assert!(!task_code_matches("abc", &item, &section, false));

        let lib = Library::new();
        fs::create_dir(lib.0.join(SELARITE_DIRECTORY)).unwrap();
        let created = create_document(&lib.0, "", "High water").unwrap();
        let section = add_section(&lib.0, &created.path, "One", Some(&created.revision)).unwrap();
        let section_id = section.sections[0].id.clone();
        let with_item = save_item(&lib.0, &section.path, &section_id, TaskItem { title: "Old".into(), ..Default::default() }, Some(&section.revision)).unwrap();
        let deleted = delete_section(&lib.0, &with_item.path, &section_id, Some(&with_item.revision)).unwrap();
        let recreated = add_section(&lib.0, &deleted.path, "Two", Some(&deleted.revision)).unwrap();
        assert_eq!(recreated.sections[0].code, "P2");
    }

    #[test]
    fn prefix_preflight_does_not_leave_marker_on_malformed_task() {
        let lib = Library::new();
        fs::create_dir(lib.0.join(SELARITE_DIRECTORY)).unwrap();
        fs::create_dir(lib.0.join("Plans")).unwrap();
        fs::write(lib.0.join("Plans/Bad.md"), "+++\nkind = 'task'\ntitle =\n+++\n").unwrap();
        assert!(set_task_prefix(&lib.0, "Plans", "RC").is_err());
        assert!(!lib.0.join("Plans").join(TASK_PREFIX_MARKER).exists());
    }

    #[test]
    fn duplicate_empty_project_prefix_is_rejected_and_nested_marker_survives() {
        let lib = Library::new();
        fs::create_dir_all(lib.0.join(SELARITE_DIRECTORY)).unwrap();
        fs::create_dir_all(lib.0.join("Projects/A/Empty")).unwrap();
        fs::create_dir_all(lib.0.join("Projects/B/Empty")).unwrap();
        fs::write(lib.0.join("Projects/A/Empty").join(TASK_PREFIX_MARKER), "RC").unwrap();
        fs::write(lib.0.join("Projects/B/Empty").join(TASK_PREFIX_MARKER), "RC").unwrap();
        assert!(set_task_prefix(&lib.0, "Projects", "RC").is_err());
        assert_eq!(fs::read_to_string(lib.0.join("Projects/A/Empty").join(TASK_PREFIX_MARKER)).unwrap(), "RC");
        assert_eq!(fs::read_to_string(lib.0.join("Projects/B/Empty").join(TASK_PREFIX_MARKER)).unwrap(), "RC");
    }

    #[test]
    fn library_code_search_accepts_prefixed_and_legacy_forms() {
        let lib = Library::new();
        fs::write(
            lib.0.join("Plan.md"),
            "+++\nkind = 'task'\ntitle = 'Plan'\n[[sections]]\nid = 'S01'\ntitle = 'First'\n[[sections.items]]\nid = 'I01'\ntitle = 'One'\n[[sections.items]]\nid = 'I02'\ntitle = 'Two'\n+++\n# body\n",
        )
        .unwrap();
        assert_eq!(find_items_by_code(&lib.0, "p1-001").unwrap().len(), 1);
        assert_eq!(find_items_by_code(&lib.0, "P1-00002").unwrap()[0].item_id, "I02");
    }

    #[test]
    fn list_ignores_notes_and_old_task_directory() {
        let lib = Library::new();
        fs::write(lib.0.join("Note.md"), "---\ntitle: Note\n---\n\nText\n").unwrap();
        create_document(&lib.0, "", "Plan").unwrap();
        fs::create_dir_all(lib.0.join(SELARITE_DIRECTORY).join("tasks")).unwrap();
        fs::write(
            lib.0.join(SELARITE_DIRECTORY).join("tasks/P0-01.md"),
            "+++
kind = 'task'
title = 'Legacy'
+++
",
        )
        .unwrap();
        let documents = list_documents(&lib.0).unwrap();
        assert_eq!(
            documents
                .iter()
                .map(|document| document.title.as_str())
                .collect::<Vec<_>>(),
            vec!["Plan"]
        );
    }

    #[test]
    fn task_candidate_only_reads_the_frontmatter() {
        assert!(is_task_document_candidate_source(
            "+++\nkind = \"task\" # explicit discriminator\n+++\n\nBody with kind = task\n"
        ));
        assert!(!is_task_document_candidate_source(
            "+++\ntitle = \"Note\"\n+++\n\nBody with kind = task\n"
        ));
    }
}
