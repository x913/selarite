mod links;
mod transaction;
pub(crate) use transaction::recover;

use crate::{
    index_path, indexed_note, is_managed_assets_folder, parse_note, safe_relative_path, search,
    search_library_root, tasks, LibraryIndex, SELARITE_DIRECTORY,
};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
};
use transaction::Edit;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Note,
    Task,
}

#[derive(Serialize)]
pub(super) struct LinkTarget {
    id: String,
    title: String,
    path: String,
    kind: Kind,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MoveResult {
    path: String,
    kind: Kind,
    changed_documents: Vec<String>,
}

fn io(error: std::io::Error) -> String {
    format!("Could not access library files: {error}")
}

fn real_folder(path: &Path) -> Result<(), String> {
    if !fs::symlink_metadata(path).map_err(io)?.is_dir() {
        return Err(format!("Expected a real folder at {}.", path.display()));
    }
    Ok(())
}

fn visible_folder(root: &Path, relative: &Path) -> Result<(), String> {
    real_folder(root)?;
    let mut folder = root.to_owned();
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("Choose a folder inside this library.".into());
        };
        if name.to_string_lossy().starts_with('.') {
            return Err("Choose a visible library folder.".into());
        }
        folder.push(name);
        real_folder(&folder)?;
        if folder.join(crate::MARKER_FILE).symlink_metadata().is_ok() {
            return Err("Choose a folder in the same library.".into());
        }
        if managed_diagrams(root, &folder)
            || (folder == root.join("assets") && is_managed_assets_folder(&folder)?)
        {
            return Err("The managed diagram directory cannot contain library documents.".into());
        }
    }
    Ok(())
}

fn regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(format!("Expected a regular file at {}.", path.display())),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(err) => Err(io(err)),
    }
}

fn managed_diagrams(root: &Path, folder: &Path) -> bool {
    let mut parts = folder.strip_prefix(root).unwrap_or(folder).iter();
    parts
        .next()
        .is_some_and(|name| name.eq_ignore_ascii_case("assets"))
        && parts
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case("diagrams"))
}

fn markdown_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    search::collect_markdown(root, root, &mut files, &|dir| {
        !managed_diagrams(root, dir) && dir.join(crate::MARKER_FILE).symlink_metadata().is_err()
    })?;
    Ok(files)
}

fn path_string(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "A document path is not valid UTF-8.".into())
}

fn identify_note(text: &str, fallback: &str) -> (String, String, Option<String>) {
    let metadata = parse_note(text, fallback).metadata;
    if !metadata.id.is_empty() {
        return (metadata.id, metadata.title, None);
    }
    let id = Uuid::new_v4().to_string();
    let mut updated = text.to_owned();
    if let Some((header, _)) = crate::note_frontmatter(text) {
        let opening = text.find('\n').unwrap() + 1;
        let newline = if text.starts_with("---\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut offset = opening;
        let existing = header.split_inclusive('\n').find_map(|line| {
            let start = offset;
            offset += line.len();
            line.split_once(':')
                .filter(|(k, _)| k.trim() == "id")
                .map(|_| start..start + line.trim_end_matches(['\r', '\n']).len())
        });
        if let Some(range) = existing {
            updated.replace_range(range, &format!("id: \"{id}\""));
        } else {
            updated.insert_str(opening, &format!("id: \"{id}\"{newline}"));
        }
    } else {
        updated.insert_str(0, &format!("---\nid: \"{id}\"\n---\n"));
    }
    (id, metadata.title, Some(updated))
}

#[tauri::command]
pub(super) async fn library_link_targets(path: String) -> Result<Vec<LinkTarget>, String> {
    tauri::async_runtime::spawn_blocking(move || indexed_targets(&path))
        .await
        .map_err(|error| format!("Could not index library documents: {error}"))?
}

fn indexed_targets(path: &str) -> Result<Vec<LinkTarget>, String> {
    let root = search_library_root(path)?;
    real_folder(&root)?;
    let _lock = tasks::with_task_lock(&root)?;
    link_targets(&root)
}

fn link_targets(root: &Path) -> Result<Vec<LinkTarget>, String> {
    let mut result = Vec::new();
    let mut identities = HashSet::new();
    let mut edits = Vec::new();
    for file in markdown_files(root)? {
        let raw = fs::read_to_string(&file).map_err(io)?;
        let path = path_string(file.strip_prefix(root).unwrap())?;
        let (kind, (id, title, replacement)) = if tasks::is_task_document_candidate_source(&raw) {
            if !tasks::is_task_document_source(&raw) {
                continue;
            }
            (Kind::Task, tasks::document_identity(&raw)?)
        } else {
            (
                Kind::Note,
                identify_note(
                    &raw,
                    file.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Untitled"),
                ),
            )
        };
        if !identities.insert((kind, id.clone())) {
            return Err(format!("Duplicate document identifier {id} at {path}."));
        }
        if replacement.is_some() {
            edits.push(Edit {
                before: file.clone(),
                after: file,
                replacement,
            });
        }
        result.push(LinkTarget {
            kind,
            id,
            title,
            path,
        });
    }
    transaction::commit(root, edits)?;
    result.sort_by_cached_key(|entry| (entry.title.to_lowercase(), entry.path.clone()));
    Ok(result)
}

fn current_index(root: &Path) -> Result<Option<LibraryIndex>, String> {
    let directory = root.join(SELARITE_DIRECTORY);
    match fs::symlink_metadata(&directory) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(io(err)),
        Ok(metadata) if !metadata.is_dir() => {
            return Err("The index directory must be a real directory.".into())
        }
        Ok(_) => {}
    }
    let path = index_path(root);
    if !regular_file(&path)? {
        return Ok(None);
    }
    let index = serde_json::from_str(&fs::read_to_string(path).map_err(io)?)
        .map_err(|err| format!("Could not read the library index: {err}"))?;
    Ok(Some(index))
}

#[tauri::command]
pub(super) async fn move_library_document(
    path: String,
    source_path: String,
    destination_folder: String,
) -> Result<MoveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        move_locked(&path, &source_path, &destination_folder)
    })
    .await
    .map_err(|error| format!("Could not move library document: {error}"))?
}

fn move_locked(
    path: &str,
    source_path: &str,
    destination_folder: &str,
) -> Result<MoveResult, String> {
    let root = search_library_root(path)?;
    real_folder(&root)?;
    let _lock = tasks::with_task_lock(&root)?;
    move_document(&root, source_path, destination_folder)
}

fn move_document(
    root: &Path,
    source_path: &str,
    destination_folder: &str,
) -> Result<MoveResult, String> {
    let source = safe_relative_path(source_path)?;
    let folder = if destination_folder.is_empty() {
        PathBuf::new()
    } else {
        safe_relative_path(destination_folder)?
    };
    visible_folder(root, source.parent().unwrap())?;
    visible_folder(root, &folder)?;
    let name = source.file_name().unwrap();
    if name.to_string_lossy().starts_with('.')
        || source
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("md"))
    {
        return Err("Choose a visible Markdown document.".into());
    }
    let target = folder.join(name);
    let from = root.join(&source);
    let to = root.join(&target);
    if !regular_file(&from)? {
        return Err("This document no longer exists.".into());
    }
    let raw = fs::read_to_string(&from).map_err(io)?;
    let kind = if tasks::is_task_document_candidate_source(&raw) {
        Kind::Task
    } else {
        Kind::Note
    };
    let path = path_string(&target)?;
    if source == target {
        return Ok(MoveResult {
            path,
            kind,
            changed_documents: Vec::new(),
        });
    }
    if regular_file(&to)? {
        return Err("A document with this name already exists in that folder.".into());
    }
    let mut edits = Vec::new();
    if kind == Kind::Note {
        let chat_target = to.with_extension("chat.json");
        if regular_file(&chat_target)? {
            return Err("A conversation with this name already exists in that folder.".into());
        }
        let chat_source = from.with_extension("chat.json");
        if regular_file(&chat_source)? {
            edits.push(Edit {
                before: chat_source,
                after: chat_target,
                replacement: None,
            });
        }
    }

    let mut index = current_index(root)?;
    let mut index_changed = false;
    let mut changed_documents = Vec::new();
    let files = markdown_files(root)?;
    if !files.contains(&from) {
        return Err("Choose a visible document from this library.".into());
    }
    for file in files {
        let relative = file.strip_prefix(root).unwrap();
        let moving = relative == source;
        let original = if moving {
            raw.clone()
        } else {
            fs::read_to_string(&file).map_err(io)?
        };
        let final_path = if moving { &target } else { relative };
        let fallback = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled");
        let base = if moving && kind == Kind::Task {
            tasks::prepare_move(root, &from, &to, &original)?
        } else if moving {
            identify_note(&original, fallback)
                .2
                .unwrap_or_else(|| original.clone())
        } else {
            original.clone()
        };
        let updated = links::rewrite(&base, relative, &source, &target);
        if !moving && updated == original {
            continue;
        }
        let new_path = path_string(final_path)?;
        if let Some(index) = &mut index {
            if !tasks::is_task_document_candidate_source(&updated) {
                let mut note = parse_note(&updated, fallback);
                note.path = new_path.clone();
                index.notes.retain(|entry| {
                    entry.path != relative.to_string_lossy() && entry.path != note.path
                });
                if !note.metadata.id.is_empty() {
                    index.notes.push(indexed_note(&note));
                }
                index_changed = true;
            }
        }
        changed_documents.push(new_path);
        edits.push(Edit {
            after: root.join(final_path),
            before: file,
            replacement: (original != updated).then_some(updated),
        });
    }
    if let Some(mut index) = index.filter(|_| index_changed) {
        index
            .notes
            .sort_by_cached_key(|entry| entry.title.to_lowercase());
        let file = index_path(root);
        edits.push(Edit {
            before: file.clone(),
            after: file,
            replacement: Some(serde_json::to_string_pretty(&index).map_err(|e| e.to_string())?),
        });
    }
    transaction::commit(root, edits)?;
    Ok(MoveResult {
        path,
        kind,
        changed_documents,
    })
}

#[cfg(test)]
mod tests;
