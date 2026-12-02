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

fn write_atomic(path: &Path, data: &str) -> Result<(), String> {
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
    #[serde(default = "default_task_priority")]
    pub priority: String,
    /// External repository commit links, newest first.
    #[serde(default)]
    pub commits: Vec<TaskCommit>,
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
            title: String::new(),
            status: default_task_status(),
            tags: Vec::new(),
            prerequisites: Vec::new(),
            code: String::new(),
            priority: default_task_priority(),
            commits: Vec::new(),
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
    #[serde(default)]
    kind: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    type_discriminator: Option<String>,
    title: String,
    #[serde(default)]
    sections: Vec<TaskSection>,
    #[serde(flatten)]
    extra: BTreeMap<String, toml::Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDocument {
    pub path: String,
    pub title: String,
    pub revision: String,
    pub sections: Vec<TaskSection>,
    /// Markdown outside the task frontmatter. This is not interpreted by the
    /// storage layer and is retained byte-for-byte across metadata edits.
    pub body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDocumentSummary {
    pub path: String,
    pub title: String,
    pub revision: String,
    pub section_count: usize,
    pub item_count: usize,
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

fn public_codes_match(left: &str, right: &str) -> bool {
    let Some((section, _)) = right.split_once('-') else {
        return false;
    };
    public_code_serial(left, section) == public_code_serial(right, section)
        && public_code_serial(left, section).is_some()
}

fn assign_missing_codes(header: &mut TaskFileHeader) {
    let mut section_numbers = HashSet::new();
    let mut next_section = 1usize;
    for (index, section) in header.sections.iter_mut().enumerate() {
        let candidate = section_number(section, index);
        let number = if section_numbers.insert(candidate) {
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
        let mut used = HashSet::new();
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
        let mut next = used
            .iter()
            .copied()
            .max()
            .and_then(|value| value.checked_add(1))
            .unwrap_or(1);
        for item in &mut section.items {
            if item.code.is_empty() {
                while used.contains(&next) {
                    next = next.checked_add(1).unwrap_or(1);
                }
                item.code = canonical_public_code(&section.code, next);
                used.insert(next);
                next = next.checked_add(1).unwrap_or(1);
            }
        }
    }
}

fn task_document_from_source(relative: &Path, source: &str) -> Result<TaskDocument, String> {
    let (mut header, body) = task_body_and_header(source)?;
    normalize_task_document(&mut header, false)?;
    assign_missing_codes(&mut header);
    Ok(TaskDocument {
        path: relative.to_string_lossy().into_owned(),
        title: header.title,
        revision: revision(source),
        sections: header.sections,
        body: body.to_owned(),
    })
}

fn render_task_document(header: &TaskFileHeader, body: &str) -> Result<String, String> {
    let fields = toml::to_string_pretty(header)
        .map_err(|error| format!("Could not encode task document: {error}"))?;
    Ok(format!("+++\n{fields}+++\n{body}"))
}

fn load_task_document(root: &Path, path: &str) -> Result<(PathBuf, TaskDocument, String), String> {
    let relative = task_relative_path(path)?;
    let file = checked_task_path(root, &relative)?;
    if !regular_file(&file)? {
        return Err("This task document no longer exists.".into());
    }
    let source = fs::read_to_string(&file).map_err(io_error)?;
    if !is_task_document_source(&source) {
        return Err("This Markdown file is not a task document.".into());
    }
    let document = task_document_from_source(&relative, &source)?;
    Ok((file, document, source))
}

fn with_task_lock(root: &Path) -> Result<File, String> {
    let marker = library_marker(root)?;
    marker.lock().map_err(io_error)?;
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
        if name == ".git" || name == SELARITE_DIRECTORY || name == MARKER_FILE {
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
            let source = fs::read_to_string(&path).map_err(io_error)?;
            let document = task_document_from_source(relative, &source)?;
            output.push(TaskDocumentSummary {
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
    if let Some(index) = reference
        .strip_prefix('P')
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
    document
        .sections
        .iter()
        .flat_map(|section| section.items.iter())
        .find(|item| {
            item.id == reference
                || item.code.eq_ignore_ascii_case(reference)
                || public_codes_match(reference, item.code.as_str())
        })
        .map(|item| item.id.clone())
        .ok_or_else(|| format!("Unknown task item: {reference}"))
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
    let header = TaskFileHeader {
        kind: TASK_KIND.to_owned(),
        type_discriminator: None,
        title: title.to_owned(),
        sections: Vec::new(),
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
    // Materialize compatibility codes before mutation so deleting or editing
    // an old document never silently renumbers surviving items.
    assign_missing_codes(&mut header);
    mutate(&mut header, &mut body)?;
    header.kind = TASK_KIND.to_owned();
    normalize_task_document(&mut header, true)?;
    assign_missing_codes(&mut header);
    let rendered = render_task_document(&header, &body)?;
    write_atomic(&file, &rendered)?;
    let relative = Path::new(path);
    task_document_from_source(relative, &rendered)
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
            item.code.clear();
        } else {
            let old_section = header
                .sections
                .iter()
                .find(|section| section.items.iter().any(|existing| existing.id == item.id))
                .map(|section| section.id.as_str());
            if old_section != Some(section_id) {
                // A move gets a fresh serial in the destination section.
                item.code.clear();
            } else {
                item.code = header
                    .sections
                    .iter()
                    .flat_map(|section| section.items.iter())
                    .find(|existing| existing.id == item.id)
                    .map(|existing| existing.code.clone())
                    .unwrap_or_default();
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
                title: blocker.title.clone(),
                status: blocker.status.clone(),
                tags: blocker.tags.clone(),
                prerequisites: Vec::new(),
                code: String::new(),
                priority: blocker.priority.clone(),
                commits: blocker.commits.clone(),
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
            kind: TASK_KIND.into(),
            type_discriminator: None,
            title: "Large".into(),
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
            extra: BTreeMap::new(),
        };
        assign_missing_codes(&mut header);
        assert_eq!(header.sections[0].items[0].code, "P5-1000");
        assert!(public_codes_match("P5-001000", "P5-1000"));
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
