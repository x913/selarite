use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{inspect_library_path, MARKER_FILE, SELARITE_DIRECTORY};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct TaskDraft {
    pub title: String,
    pub phase: String,
    pub status: String,
    pub tags: Vec<String>,
    pub dependencies: Vec<String>,
}

#[derive(Debug, Serialize)]
pub(super) struct Task {
    pub id: String,
    pub revision: String,
    #[serde(flatten)]
    pub draft: TaskDraft,
}

#[derive(Serialize)]
pub(super) struct TaskBoard {
    pub phases: Vec<String>,
    pub tasks: Vec<Task>,
}

// Unknown frontmatter values and the entire Markdown body survive edits in Selarite.
#[derive(Deserialize, Serialize)]
struct Header {
    #[serde(flatten)]
    draft: TaskDraft,
    #[serde(flatten)]
    extra: BTreeMap<String, toml::Value>,
}

fn io_error(error: std::io::Error) -> String {
    format!("Could not access task files: {error}")
}

fn directory(root: &Path, create: bool) -> Result<Option<PathBuf>, String> {
    let mut path = root.to_owned();
    for part in [SELARITE_DIRECTORY, "tasks"] {
        path.push(part);
        if create {
            match fs::create_dir(&path) {
                Ok(()) => (),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
                Err(e) => return Err(io_error(e)),
            }
        }
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_dir() => (),
            Ok(_) => return Err(format!("Expected a directory at {}.", path.display())),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_error(e)),
        }
    }
    Ok(Some(path))
}

fn regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(format!("Expected a regular file at {}.", path.display())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io_error(e)),
    }
}

fn library_marker(root: &Path) -> Result<File, String> {
    // The marker is stable for the lifetime of the library. Desktop and MCP lock
    // the same inode even when task files are atomically replaced.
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

fn phases(dir: &Path) -> Result<Vec<String>, String> {
    let path = dir.join("phases.json");
    if !regular_file(&path)? {
        return Ok(Vec::new());
    }
    serde_json::from_str(&fs::read_to_string(path).map_err(io_error)?)
        .map_err(|error| format!("Could not read task phases: {error}"))
}

fn visible_phases(phases: &[String]) -> Vec<String> {
    phases.iter().filter(|phase| !phase.is_empty()).cloned().collect()
}

fn read_markdown(content: &str) -> Result<(Header, &str), String> {
    // Keep the body byte-for-byte, including blank lines and Windows line endings.
    let (opening, rest) = content
        .split_once('\n')
        .ok_or("Missing task frontmatter.")?;
    if opening.trim_end() != "+++" {
        return Err("Missing task frontmatter.".into());
    }
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "+++" {
            let header = toml::from_str(&rest[..offset])
                .map_err(|error| format!("Invalid task frontmatter: {error}"))?;
            return Ok((header, &rest[offset + line.len()..]));
        }
        offset += line.len();
    }
    Err("Unclosed task frontmatter.".into())
}

fn revision(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

fn parse_id(id: &str) -> Option<(u32, u32)> {
    let (phase, number) = id.strip_prefix('P')?.split_once('-')?;
    if ![phase, number]
        .iter()
        .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit()))
    {
        return None;
    }
    Some((phase.parse().ok()?, number.parse().ok()?))
}

fn read_board(dir: &Path) -> Result<TaskBoard, String> {
    let phases = visible_phases(&phases(dir)?);
    let mut tasks = Vec::new();
    for entry in fs::read_dir(dir).map_err(io_error)? {
        let path = entry.map_err(io_error)?.path();
        if path.extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or("Invalid task filename.")?;
        parse_id(id).ok_or_else(|| format!("Invalid task ID: {id}"))?;
        if !regular_file(&path)? {
            continue;
        }
        let source = fs::read_to_string(&path).map_err(io_error)?;
        let (header, _) = read_markdown(&source).map_err(|e| format!("{id}: {e}"))?;
        validate_fields(&header.draft, &phases)?;
        tasks.push(Task {
            id: id.to_owned(),
            revision: revision(&source),
            draft: header.draft,
        });
    }
    tasks.sort_by_key(|t| parse_id(&t.id));
    Ok(TaskBoard { tasks, phases })
}

pub(super) fn board(root: &Path) -> Result<TaskBoard, String> {
    let marker = library_marker(root)?;
    marker.lock_shared().map_err(io_error)?;
    match directory(root, false)? {
        Some(dir) => read_board(&dir),
        None => Ok(TaskBoard {
            tasks: Vec::new(),
            phases: Vec::new(),
        }),
    }
}

pub(super) fn add_phase(root: &Path, name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a section name.".into());
    }
    let marker = library_marker(root)?;
    marker.lock().map_err(io_error)?;
    let dir = directory(root, true)?.ok_or("Missing tasks directory.")?;
    let mut phases = phases(&dir)?;
    if phases
        .iter()
        .filter(|phase| !phase.is_empty())
        .any(|phase| phase.to_lowercase() == name.to_lowercase())
    {
        return Err("This section already exists.".into());
    }
    phases.push(name.to_owned());
    write_atomic(
        &dir.join("phases.json"),
        &serde_json::to_string_pretty(&phases).map_err(|e| e.to_string())?,
    )
}

pub(super) fn delete_phase(root: &Path, name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a section name.".into());
    }
    let marker = library_marker(root)?;
    marker.lock().map_err(io_error)?;
    let dir = directory(root, false)?.ok_or("This library has no task sections.")?;
    let mut phase_names = phases(&dir)?;
    let index = phase_names
        .iter()
        .position(|phase| phase == name)
        .ok_or("This section no longer exists.")?;
    let board = read_board(&dir)?;
    if board.tasks.iter().any(|task| task.draft.phase == name) {
        return Err("A section can be deleted only after its tasks are moved or removed.".into());
    }
    phase_names[index].clear();
    write_atomic(
        &dir.join("phases.json"),
        &serde_json::to_string_pretty(&phase_names).map_err(|e| e.to_string())?,
    )
}

fn validate_fields(draft: &TaskDraft, phases: &[String]) -> Result<(), String> {
    if draft.title.trim().is_empty() {
        return Err("Enter a task title.".into());
    }
    if !phases.contains(&draft.phase) {
        return Err("Choose an existing section.".into());
    }
    if !matches!(
        draft.status.as_str(),
        "discussion" | "planned" | "active" | "done"
    ) {
        return Err(format!("Unknown task status: {}", draft.status));
    }
    Ok(())
}

fn validate_dependencies(tasks: &[Task], id: &str, dependencies: &[String]) -> Result<(), String> {
    let mut seen = HashSet::new();
    let mut pending = dependencies.iter().collect::<Vec<_>>();
    while let Some(dependency) = pending.pop() {
        if dependency == id {
            return Err("A task cannot depend on itself, even indirectly.".into());
        }
        if !seen.insert(dependency) {
            continue;
        }
        let other = tasks
            .iter()
            .find(|t| &t.id == dependency)
            .ok_or_else(|| format!("Unknown task dependency: {dependency}"))?;
        pending.extend(&other.draft.dependencies);
    }
    Ok(())
}

pub(super) fn save(
    root: &Path,
    mut draft: TaskDraft,
    id: Option<&str>,
    expected_revision: Option<&str>,
) -> Result<Task, String> {
    let marker = library_marker(root)?;
    marker.lock().map_err(io_error)?;
    let dir = directory(root, false)?.ok_or("Create a section first.")?;
    let stored_phases = phases(&dir)?;
    let board = read_board(&dir)?;
    draft.title = draft.title.trim().to_owned();
    validate_fields(&draft, &visible_phases(&stored_phases))?;
    let mut seen = HashSet::new();
    draft.tags = draft
        .tags
        .into_iter()
        .map(|t| t.trim().trim_start_matches('#').trim().to_owned())
        .filter(|t| !t.is_empty() && seen.insert(t.to_lowercase()))
        .collect();
    seen.clear();
    draft.dependencies.retain(|id| seen.insert(id.clone()));
    let (id, extra, body) = if let Some(id) = id {
        let current = board
            .tasks
            .iter()
            .find(|task| task.id == id)
            .ok_or("Task no longer exists.")?;
        let content = fs::read_to_string(dir.join(format!("{id}.md"))).map_err(io_error)?;
        if expected_revision != Some(&current.revision) || revision(&content) != current.revision {
            return Err("Task changed. Refresh the dashboard before saving.".into());
        }
        let (header, body) = read_markdown(&content)?;
        (current.id.clone(), header.extra, body.to_owned())
    } else {
        if expected_revision.is_some() {
            return Err("A new task has no revision.".into());
        }
        let phase_number = stored_phases
            .iter()
            .position(|p| p == &draft.phase)
            .ok_or("Unknown section.")? as u32;
        let highest = board
            .tasks
            .iter()
            .filter_map(|task| parse_id(&task.id))
            .filter(|(p, _)| *p == phase_number)
            .map(|(_, n)| n)
            .max()
            .unwrap_or(0);
        let next = highest.checked_add(1).ok_or("Task ID limit reached.")?;
        (
            format!("P{phase_number}-{next:02}"),
            BTreeMap::new(),
            String::new(),
        )
    };
    validate_dependencies(&board.tasks, &id, &draft.dependencies)?;
    let header = Header { draft, extra };
    let fields =
        toml::to_string_pretty(&header).map_err(|e| format!("Could not encode task: {e}"))?;
    let content = format!("+++\n{fields}+++\n{body}");
    write_atomic(&dir.join(format!("{id}.md")), &content)?;
    Ok(Task {
        id,
        revision: revision(&content),
        draft: header.draft,
    })
}

fn task_root(path: &str) -> Result<&Path, String> {
    let root = Path::new(path);
    if inspect_library_path(root)?.kind != "valid" {
        return Err("This is not a Selarite library.".into());
    }
    Ok(root)
}

#[tauri::command]
pub(super) fn task_board(path: String) -> Result<TaskBoard, String> {
    board(task_root(&path)?)
}

#[tauri::command]
pub(super) fn save_task(
    path: String,
    draft: TaskDraft,
    id: Option<String>,
    expected_revision: Option<String>,
) -> Result<Task, String> {
    save(
        task_root(&path)?,
        draft,
        id.as_deref(),
        expected_revision.as_deref(),
    )
}

#[tauri::command]
pub(super) fn add_task_phase(path: String, name: String) -> Result<(), String> {
    add_phase(task_root(&path)?, &name)
}

#[tauri::command]
pub(super) fn delete_task_phase(path: String, name: String) -> Result<(), String> {
    delete_phase(task_root(&path)?, &name)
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

    fn draft(title: &str) -> TaskDraft {
        TaskDraft {
            title: title.into(),
            phase: "Начало".into(),
            status: "planned".into(),
            tags: vec![" #NPC ".into(), "npc".into()],
            dependencies: vec![],
        }
    }

    #[test]
    fn empty_board_is_read_only_and_empty_phases_persist() {
        let lib = Library::new();
        assert!(board(&lib.0).unwrap().phases.is_empty());
        assert!(!lib.0.join(SELARITE_DIRECTORY).exists());
        add_phase(&lib.0, " Начало ").unwrap();
        assert!(add_phase(&lib.0, "начало").is_err());
        assert_eq!(board(&lib.0).unwrap().phases, vec!["Начало"]);
        assert!(board(&lib.0).unwrap().tasks.is_empty());
    }

    #[test]
    fn markdown_roundtrip_preserves_external_body_and_stable_links() {
        let lib = Library::new();
        add_phase(&lib.0, "Начало").unwrap();
        add_phase(&lib.0, "Далее").unwrap();
        let task = save(&lib.0, draft("Диалоги"), None, None).unwrap();
        assert_eq!(task.id, "P0-01");
        assert_eq!(task.draft.tags, vec!["NPC"]);
        let path = directory(&lib.0, false).unwrap().unwrap().join("P0-01.md");
        let changed = fs::read_to_string(&path).unwrap();
        let body = "\r\nОписание\r\n\r\n- [ ] Шаг\r\n+++\r\n";
        let source = changed.replacen("+++\n", "+++\nowner = 'me'\n", 1) + body;
        fs::write(&path, &source).unwrap();
        assert!(save(
            &lib.0,
            draft("Другое"),
            Some(&task.id),
            Some(&task.revision)
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        let fresh = board(&lib.0).unwrap().tasks.pop().unwrap();
        let mut modified = fresh.draft;
        modified.phase = "Далее".into();
        let updated = save(&lib.0, modified, Some(&task.id), Some(&fresh.revision)).unwrap();
        assert_eq!(updated.id, "P0-01");
        let result = fs::read_to_string(&path).unwrap();
        let (fields, actual_body) = read_markdown(&result).unwrap();
        assert_eq!(actual_body, body);
        assert_eq!(fields.extra["owner"].as_str(), Some("me"));
        let mut next = draft("Магазин");
        next.dependencies.push(updated.id);
        let second = save(&lib.0, next, None, None).unwrap();
        assert_eq!(second.id, "P0-02");
        let mut cycle = updated.draft;
        cycle.dependencies.push(second.id);
        assert!(save(&lib.0, cycle, Some("P0-01"), Some(&updated.revision)).is_err());
    }

    #[test]
    fn stale_concurrent_updates_cannot_both_succeed() {
        let lib = Library::new();
        add_phase(&lib.0, "Начало").unwrap();
        let task = save(&lib.0, draft("Initial"), None, None).unwrap();
        std::thread::scope(|scope| {
            let save_title =
                |name: &str| save(&lib.0, draft(name), Some(&task.id), Some(&task.revision));
            let a = scope.spawn(move || save_title("Left"));
            let b = scope.spawn(move || save_title("Right"));
            assert_ne!(a.join().unwrap().is_ok(), b.join().unwrap().is_ok());
        });
    }

    #[test]
    fn empty_sections_can_be_deleted_but_non_empty_sections_cannot() {
        let lib = Library::new();
        add_phase(&lib.0, "Начало").unwrap();
        add_phase(&lib.0, "Середина").unwrap();
        add_phase(&lib.0, "Конец").unwrap();
        let mut middle = draft("Работа");
        middle.phase = "Середина".into();
        let task = save(&lib.0, middle, None, None).unwrap();
        assert_eq!(task.id, "P1-01");
        assert!(delete_phase(&lib.0, "Середина").is_err());
        delete_phase(&lib.0, "Начало").unwrap();
        assert_eq!(board(&lib.0).unwrap().phases, vec!["Середина", "Конец"]);
        add_phase(&lib.0, "Новый раздел").unwrap();
        let mut next = draft("Следующая работа");
        next.phase = "Новый раздел".into();
        let created = save(&lib.0, next, None, None).unwrap();
        assert_eq!(created.id, "P3-01");
        assert!(lib.0.join(SELARITE_DIRECTORY).join("tasks/P1-01.md").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_cannot_redirect_task_storage() {
        let lib = Library::new();
        let outside = Library::new();
        std::os::unix::fs::symlink(&outside.0, lib.0.join(SELARITE_DIRECTORY)).unwrap();
        assert!(board(&lib.0).is_err());
        assert!(add_phase(&lib.0, "Начало").is_err());
        assert!(!outside.0.join("tasks").exists());
    }
}
