use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
};

use serde::Serialize;
use uuid::Uuid;

use crate::{library_root, safe_relative_path, tasks};

const DIAGRAMS_DIRECTORY: &str = "assets/diagrams";
const RENAME_RETRIES: usize = 3;
static DRAWING_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn drawing_lock() -> &'static Mutex<()> {
    DRAWING_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteDrawing {
    pub scene: String,
    pub svg: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct SavedNoteDrawing {
    pub src: String,
}

fn io_error(error: std::io::Error) -> String {
    format!("Could not access diagram files: {error}")
}

fn real_directory(path: &Path, description: &str) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            format!("The {description} does not exist.")
        } else {
            io_error(error)
        }
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!("The {description} must be a real directory."));
    }
    Ok(())
}

fn real_directory_chain(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    real_directory(root, "library root")?;
    let mut current = root.to_owned();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            if matches!(component, Component::CurDir) {
                continue;
            }
            return Err("The diagram directory must stay inside the library.".to_owned());
        };
        current.push(name);
        real_directory(&current, "diagram directory")?;
    }
    Ok(current)
}

fn checked_note(root: &Path, note_path: &str) -> Result<PathBuf, String> {
    let relative = safe_relative_path(note_path)?;
    if relative
        .extension()
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can contain diagrams.".to_owned());
    }
    let parent = relative.parent().unwrap_or_else(|| Path::new("."));
    real_directory_chain(root, parent)?;
    let note = root.join(&relative);
    let metadata = fs::symlink_metadata(&note).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "This note no longer exists.".to_owned()
        } else {
            io_error(error)
        }
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("The note must be a regular file.".to_owned());
    }
    let source = fs::read_to_string(&note).map_err(io_error)?;
    if tasks::is_task_document_candidate_source(&source) {
        return Err("Task documents cannot contain diagrams.".to_owned());
    }
    Ok(note)
}

fn checked_id(drawing_id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(drawing_id).map_err(|_| "The drawing ID must be a UUID.".to_owned())
}

fn diagram_paths(
    root: &Path,
    id: Uuid,
    create_directory: bool,
) -> Result<(PathBuf, PathBuf), String> {
    let assets = root.join("assets");
    if create_directory {
        match fs::symlink_metadata(&assets) {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err("The assets path must be a real directory.".to_owned());
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&assets).map_err(io_error)?;
            }
            Err(error) => return Err(io_error(error)),
        }
        let diagrams = assets.join("diagrams");
        match fs::symlink_metadata(&diagrams) {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err("The diagrams path must be a real directory.".to_owned());
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&diagrams).map_err(io_error)?;
            }
            Err(error) => return Err(io_error(error)),
        }
    }
    let directory = real_directory_chain(root, Path::new(DIAGRAMS_DIRECTORY))?;
    let stem = id.to_string();
    let svg = directory.join(format!("{stem}.svg"));
    let scene = directory.join(format!("{stem}.excalidraw"));
    Ok((scene, svg))
}

fn read_regular_file(path: &Path, missing: &str) -> Result<String, String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            missing.to_owned()
        } else {
            io_error(error)
        }
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("The diagram file must be a regular file.".to_owned());
    }
    fs::read_to_string(path).map_err(io_error)
}

fn write_temp(path: &Path, data: &str) -> Result<PathBuf, String> {
    let temporary = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(io_error)?;
    let result = file
        .write_all(data.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        return Err(io_error(error));
    }
    Ok(temporary)
}

fn rename_with_retry(source: &Path, target: &Path) -> Result<(), String> {
    for attempt in 0..RENAME_RETRIES {
        match fs::rename(source, target) {
            Ok(()) => return Ok(()),
            Err(error)
                if error.kind() == std::io::ErrorKind::Interrupted
                    && attempt + 1 < RENAME_RETRIES =>
            {
                continue
            }
            Err(error) => return Err(io_error(error)),
        }
    }
    Err("Could not rename diagram file.".to_owned())
}

fn validate_scene(scene: &str) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(scene)
        .map(|_| ())
        .map_err(|error| format!("The Excalidraw scene is not valid JSON: {error}"))
}

fn existing_regular_or_missing(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err("The diagram target must be a regular file.".to_owned())
        }
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_error(error)),
    }
}

fn atomic_write_pair(
    scene_path: &Path,
    scene: &str,
    svg_path: &Path,
    svg: &str,
) -> Result<(), String> {
    let scene_exists = existing_regular_or_missing(scene_path)?;
    let svg_exists = existing_regular_or_missing(svg_path)?;
    let scene_temp = scene_path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let svg_temp = svg_path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let scene_stage = match write_temp(&scene_temp, scene) {
        Ok(path) => path,
        Err(error) => return Err(error),
    };
    let svg_stage = match write_temp(&svg_temp, svg) {
        Ok(path) => path,
        Err(error) => {
            let _ = fs::remove_file(scene_stage);
            return Err(error);
        }
    };
    let scene_backup = scene_path.with_file_name(format!(".{}.bak", Uuid::new_v4()));
    let svg_backup = svg_path.with_file_name(format!(".{}.bak", Uuid::new_v4()));
    if scene_exists {
        if let Err(error) = rename_with_retry(scene_path, &scene_backup) {
            let _ = fs::remove_file(scene_stage);
            let _ = fs::remove_file(svg_stage);
            return Err(error);
        }
    }
    if svg_exists {
        if let Err(error) = rename_with_retry(svg_path, &svg_backup) {
            if scene_exists {
                let _ = rename_with_retry(&scene_backup, scene_path);
            }
            let _ = fs::remove_file(scene_stage);
            let _ = fs::remove_file(svg_stage);
            return Err(error);
        }
    }
    let commit = rename_with_retry(&scene_stage, scene_path)
        .and_then(|_| rename_with_retry(&svg_stage, svg_path));
    if let Err(error) = commit {
        let _ = fs::remove_file(scene_path);
        let _ = fs::remove_file(svg_path);
        if scene_exists {
            let _ = rename_with_retry(&scene_backup, scene_path);
        }
        if svg_exists {
            let _ = rename_with_retry(&svg_backup, svg_path);
        }
        let _ = fs::remove_file(&scene_stage);
        let _ = fs::remove_file(&svg_stage);
        return Err(error);
    }
    if scene_exists {
        let _ = fs::remove_file(scene_backup);
    }
    if svg_exists {
        let _ = fs::remove_file(svg_backup);
    }
    Ok(())
}

fn relative_src(note: &Path, root: &Path, svg: &Path) -> Result<String, String> {
    let note_parent = note
        .parent()
        .ok_or_else(|| "The note has no parent directory.".to_owned())?;
    if !svg.starts_with(root) {
        return Err("The diagram path must stay inside the library.".to_owned());
    }
    let parent_relative = note_parent
        .strip_prefix(root)
        .map_err(|_| "The note path must stay inside the library.".to_owned())?;
    let depth = parent_relative.components().count();
    let mut prefix = (0..depth).map(|_| "../").collect::<String>();
    prefix.push_str(
        &svg.strip_prefix(root)
            .map_err(|_| "The diagram path must stay inside the library.".to_owned())?
            .to_string_lossy()
            .replace('\\', "/"),
    );
    Ok(prefix)
}

#[tauri::command]
pub(crate) fn load_note_drawing(
    path: String,
    note_path: String,
    drawing_id: String,
) -> Result<NoteDrawing, String> {
    let root = library_root(&path)?;
    let _note = checked_note(&root, &note_path)?;
    let id = checked_id(&drawing_id)?;
    let _guard = drawing_lock()
        .lock()
        .map_err(|_| "Diagram storage lock is poisoned.".to_owned())?;
    let (scene_path, svg_path) = diagram_paths(&root, id, false)?;
    Ok(NoteDrawing {
        scene: read_regular_file(&scene_path, "The diagram scene does not exist.")?,
        svg: read_regular_file(&svg_path, "The diagram preview does not exist.")?,
    })
}

#[tauri::command]
pub(crate) fn save_note_drawing(
    path: String,
    note_path: String,
    drawing_id: String,
    scene: String,
    svg: String,
) -> Result<SavedNoteDrawing, String> {
    validate_scene(&scene)?;
    let root = library_root(&path)?;
    let note = checked_note(&root, &note_path)?;
    let id = checked_id(&drawing_id)?;
    let _guard = drawing_lock()
        .lock()
        .map_err(|_| "Diagram storage lock is poisoned.".to_owned())?;
    let (scene_path, svg_path) = diagram_paths(&root, id, true)?;
    atomic_write_pair(&scene_path, &scene, &svg_path, &svg)?;
    Ok(SavedNoteDrawing {
        src: relative_src(&note, &root, &svg_path)?,
    })
}

#[tauri::command]
pub(crate) fn get_note_drawing_preview(
    path: String,
    note_path: String,
    drawing_id: String,
) -> Result<String, String> {
    let root = library_root(&path)?;
    let _note = checked_note(&root, &note_path)?;
    let id = checked_id(&drawing_id)?;
    let _guard = drawing_lock()
        .lock()
        .map_err(|_| "Diagram storage lock is poisoned.".to_owned())?;
    let (_, svg_path) = diagram_paths(&root, id, false)?;
    read_regular_file(&svg_path, "The diagram preview does not exist.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("selarite-drawing-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join(DIAGRAMS_DIRECTORY)).unwrap();
        fs::write(
            root.join(".localnotes"),
            r#"{"formatVersion":1,"libraryId":"x","displayName":"x","createdAt":"x"}"#,
        )
        .unwrap();
        let note = root.join("notes/deep/Note.md");
        fs::create_dir_all(note.parent().unwrap()).unwrap();
        fs::write(
            &note,
            "---\nid: note\ntitle: Note\ntags: []\nsubtopics: []\n---\n\n# Note\n",
        )
        .unwrap();
        (root, note)
    }

    #[test]
    fn round_trip_nested_note_and_relative_src() {
        let (root, note) = fixture();
        let id = Uuid::new_v4();
        let scene =
            r#"{"elements":[{"type":"rectangle"}],"files":{"img":{"mimeType":"image/png"}}}"#;
        let (scene_path, svg_path) = diagram_paths(&root, id, false).unwrap();
        fs::write(&scene_path, scene).unwrap();
        fs::write(&svg_path, "<svg viewBox=\"0 0 1 1\"></svg>").unwrap();
        assert_eq!(read_regular_file(&scene_path, "missing").unwrap(), scene);
        assert_eq!(
            relative_src(&note, &root, &svg_path).unwrap(),
            "../../assets/diagrams/".to_owned() + &id.to_string() + ".svg"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn commands_round_trip_nested_note() {
        let (root, _) = fixture();
        let id = Uuid::new_v4().to_string();
        let saved = save_note_drawing(
            root.to_string_lossy().into_owned(),
            "notes/deep/Note.md".to_owned(),
            id.clone(),
            r#"{"elements":[],"files":{"image":{"mimeType":"image/png"}}}"#.to_owned(),
            "<svg></svg>".to_owned(),
        )
        .unwrap();
        assert_eq!(saved.src, format!("../../assets/diagrams/{id}.svg"));
        let loaded = load_note_drawing(
            root.to_string_lossy().into_owned(),
            "notes/deep/Note.md".to_owned(),
            id,
        )
        .unwrap();
        assert!(loaded.scene.contains("files"));
        assert_eq!(loaded.svg, "<svg></svg>");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn overwrite_replaces_both_files_without_staging_artifacts() {
        let (root, _) = fixture();
        let id = Uuid::new_v4().to_string();
        let args = || {
            (
                root.to_string_lossy().into_owned(),
                "notes/deep/Note.md".to_owned(),
                id.clone(),
            )
        };
        save_note_drawing(
            args().0,
            args().1,
            args().2,
            r#"{"version":1}"#.to_owned(),
            "<svg>one</svg>".to_owned(),
        )
        .unwrap();
        save_note_drawing(
            args().0,
            args().1,
            args().2,
            r#"{"version":2}"#.to_owned(),
            "<svg>two</svg>".to_owned(),
        )
        .unwrap();
        let loaded = load_note_drawing(args().0, args().1, args().2).unwrap();
        assert!(loaded.scene.contains("2"));
        assert_eq!(loaded.svg, "<svg>two</svg>");
        assert!(!fs::read_dir(root.join(DIAGRAMS_DIRECTORY))
            .unwrap()
            .any(|entry| {
                let name = entry.unwrap().file_name().to_string_lossy().into_owned();
                name.ends_with(".tmp") || name.ends_with(".bak")
            }));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_existing_target_is_rejected_before_staging() {
        let (root, _) = fixture();
        let id = Uuid::new_v4();
        let (scene_path, svg_path) = diagram_paths(&root, id, false).unwrap();
        fs::write(&scene_path, r#"{"old":true}"#).unwrap();
        fs::create_dir(&svg_path).unwrap();
        let result = atomic_write_pair(&scene_path, r#"{"new":true}"#, &svg_path, "<svg />");
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(scene_path).unwrap(), r#"{"old":true}"#);
        assert!(!fs::read_dir(root.join(DIAGRAMS_DIRECTORY))
            .unwrap()
            .any(|entry| {
                let name = entry.unwrap().file_name().to_string_lossy().into_owned();
                name.ends_with(".tmp") || name.ends_with(".bak")
            }));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_invalid_scene_and_symlinked_directory() {
        assert!(validate_scene("not json").is_err());
        let (root, _note) = fixture();
        let outside = root
            .parent()
            .unwrap()
            .join(format!("outside-{}", Uuid::new_v4()));
        fs::create_dir(&outside).unwrap();
        fs::remove_dir_all(root.join("assets/diagrams")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("assets/diagrams")).unwrap();
        assert!(diagram_paths(&root, Uuid::new_v4(), false).is_err());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
