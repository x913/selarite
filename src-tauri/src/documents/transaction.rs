// A published manifest means "undo on next access". Keep both original and
// staged inodes until every rename succeeds. Removing the manifest commits.
use super::{io, real_folder, regular_file};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Component, Path, PathBuf},
};

const DIRECTORY: &str = "pending-document-move";
const MANIFEST: &str = "manifest.json";

pub(super) struct Edit {
    pub before: PathBuf,
    pub after: PathBuf,
    pub replacement: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Record {
    before: PathBuf,
    after: PathBuf,
}

fn journal_dir(root: &Path) -> PathBuf {
    root.join(crate::SELARITE_DIRECTORY).join(DIRECTORY)
}

fn checked_file(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let index = Path::new(".selarite/index.json");
    let name = relative
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid recovery filename.")?;
    if relative != index
        && !(relative
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            || name.ends_with(".chat.json"))
    {
        return Err("Invalid document recovery path.".into());
    }
    if relative.starts_with("assets/diagrams") {
        return Err("Invalid managed directory recovery path.".into());
    }
    let mut path = root.to_owned();
    for part in relative.components() {
        let Component::Normal(part) = part else {
            return Err("Invalid recovery path outside the library.".into());
        };
        if part.to_string_lossy().starts_with('.') && relative != index {
            return Err("Invalid hidden recovery path.".into());
        }
        real_folder(&path)?;
        path.push(part);
    }
    regular_file(&path)?;
    Ok(path)
}

fn backup(dir: &Path, i: usize) -> PathBuf {
    dir.join(format!("{i}.original"))
}
fn stage(dir: &Path, i: usize) -> PathBuf {
    dir.join(format!("{i}.new"))
}

fn install_copy(dir: &Path, inode: &Path, dest: &Path) -> Result<(), String> {
    let temporary = dir.join("install.tmp");
    if regular_file(&temporary)? {
        fs::remove_file(&temporary).map_err(io)?;
    }
    fs::hard_link(inode, &temporary).map_err(io)?;
    fs::rename(temporary, dest).map_err(io)
}

fn prepare(root: &Path, dir: &Path, edits: Vec<Edit>) -> Result<Vec<Record>, String> {
    let mut records = Vec::new();
    for (i, edit) in edits.into_iter().enumerate() {
        let relative = |path: &Path| {
            path.strip_prefix(root)
                .map(Path::to_owned)
                .map_err(|_| "Invalid document transaction path.")
        };
        let record = Record {
            before: relative(&edit.before)?,
            after: relative(&edit.after)?,
        };
        checked_file(root, &record.before)?;
        checked_file(root, &record.after)?;
        fs::hard_link(&edit.before, backup(dir, i)).map_err(io)?;
        if let Some(text) = edit.replacement {
            let mut file = fs::File::create_new(stage(dir, i)).map_err(io)?;
            file.write_all(text.as_bytes()).map_err(io)?;
            file.set_permissions(fs::metadata(&edit.before).map_err(io)?.permissions())
                .map_err(io)?;
            file.sync_all().map_err(io)?;
        } else {
            fs::hard_link(&edit.before, stage(dir, i)).map_err(io)?;
        }
        records.push(record);
    }
    let manifest = serde_json::to_string(&records).map_err(|e| e.to_string())?;
    crate::tasks::write_atomic(&dir.join(MANIFEST), &manifest)?;
    Ok(records)
}

fn apply(root: &Path, dir: &Path, index: usize, record: &Record) -> Result<(), String> {
    let from = checked_file(root, &record.before)?;
    let to = checked_file(root, &record.after)?;
    if !same_file::is_same_file(&from, backup(dir, index)).map_err(io)? {
        return Err(format!(
            "{} changed during the move.",
            record.before.display()
        ));
    }
    let staged = stage(dir, index);
    if from == to {
        install_copy(dir, &staged, &to)
    } else {
        fs::hard_link(staged, &to).map_err(io)?;
        fs::remove_file(from).map_err(io)
    }
}

fn rollback(root: &Path, dir: &Path, records: &[Record]) -> Result<(), String> {
    for (i, record) in records.iter().enumerate().rev() {
        let from = checked_file(root, &record.before)?;
        let to = checked_file(root, &record.after)?;
        let original = backup(dir, i);
        let new = stage(dir, i);
        if !regular_file(&original)? || !regular_file(&new)? {
            return Err("Recovery backup is missing.".into());
        }
        let installed = regular_file(&to)? && same_file::is_same_file(&to, &new).map_err(io)?;
        if from == to {
            if installed {
                install_copy(dir, &original, &from)?;
            } else if !regular_file(&from)?
                || !same_file::is_same_file(&from, &original).map_err(io)?
            {
                return Err(format!(
                    "{} changed outside Selarite during recovery.",
                    record.before.display()
                ));
            }
        } else {
            if !regular_file(&from)? {
                fs::hard_link(original, &from).map_err(io)?;
            } else if installed && !same_file::is_same_file(&from, &original).map_err(io)? {
                return Err(format!(
                    "{} was recreated during recovery.",
                    record.before.display()
                ));
            }
            if installed {
                fs::remove_file(to).map_err(io)?;
            }
        }
    }
    Ok(())
}

fn finish(dir: &Path) -> Result<(), String> {
    if regular_file(&dir.join(MANIFEST))? {
        fs::remove_file(dir.join(MANIFEST)).map_err(io)?;
    }
    // At this point the operation has committed or fully rolled back. Cleanup
    // can be retried without changing any document.
    let _ = fs::remove_dir_all(dir);
    Ok(())
}

pub(crate) fn recover(root: &Path) -> Result<(), String> {
    let parent = root.join(crate::SELARITE_DIRECTORY);
    match fs::symlink_metadata(&parent) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(io(err)),
        Ok(metadata) if !metadata.is_dir() => {
            return Err("The Selarite data directory must be a real directory.".into())
        }
        _ => {}
    }
    let dir = journal_dir(root);
    match fs::symlink_metadata(&dir) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(io(err)),
        Ok(meta) if !meta.is_dir() => {
            return Err("The document recovery directory must be a real directory.".into())
        }
        _ => {}
    }
    if regular_file(&dir.join(MANIFEST))? {
        let manifest = fs::read(dir.join(MANIFEST)).map_err(io)?;
        let records: Vec<Record> = serde_json::from_slice(&manifest)
            .map_err(|e| format!("Invalid document recovery manifest: {e}"))?;
        rollback(root, &dir, &records)
            .map_err(|err| format!("{err} Originals retained in {}.", dir.display()))?;
    }
    finish(&dir)
}

pub(super) fn commit(root: &Path, edits: Vec<Edit>) -> Result<(), String> {
    if edits.is_empty() {
        return Ok(());
    }
    let dir = journal_dir(root);
    let parent = dir.parent().unwrap();
    if let Err(err) = fs::create_dir(parent) {
        if err.kind() != ErrorKind::AlreadyExists {
            return Err(io(err));
        }
    }
    real_folder(parent)?;
    fs::create_dir(&dir).map_err(io)?;
    let records = match prepare(root, &dir, edits) {
        Ok(records) => records,
        Err(err) => {
            finish(&dir)?;
            return Err(err);
        }
    };
    for (i, record) in records.iter().enumerate() {
        if let Err(err) = apply(root, &dir, i, record) {
            recover(root).map_err(|rollback| format!("{err} {rollback}"))?;
            return Err(err);
        }
    }
    finish(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn next_library_lock_recovers_interrupted_move_and_content_replacement() {
        let root = std::env::temp_dir().join(format!("selarite-recovery-{}", uuid::Uuid::new_v4()));
        let dir = journal_dir(&root);
        fs::create_dir_all(&dir).unwrap();
        fs::create_dir(root.join("Folder")).unwrap();
        fs::write(root.join(".localnotes"), "").unwrap();
        fs::write(root.join("Note.md"), "old").unwrap();
        fs::write(root.join("Other.md"), "[note](Note.md)").unwrap();
        let records = prepare(
            &root,
            &dir,
            vec![
                Edit {
                    before: root.join("Note.md"),
                    after: root.join("Folder/Note.md"),
                    replacement: Some("moved".into()),
                },
                Edit {
                    before: root.join("Other.md"),
                    after: root.join("Other.md"),
                    replacement: Some("[note](Folder/Note.md)".into()),
                },
            ],
        )
        .unwrap();
        for (i, record) in records.iter().enumerate() {
            apply(&root, &dir, i, record).unwrap();
        }

        // Simulate process exit between installation and the commit point.
        let lock = crate::tasks::with_task_lock(&root).unwrap();
        assert_eq!(fs::read_to_string(root.join("Note.md")).unwrap(), "old");
        assert_eq!(
            fs::read_to_string(root.join("Other.md")).unwrap(),
            "[note](Note.md)"
        );
        assert!(!root.join("Folder/Note.md").exists());
        assert!(!dir.exists());
        drop(lock);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn later_collision_rolls_back_without_overwriting_competing_document() {
        let root = std::env::temp_dir().join(format!("selarite-rollback-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("Nested")).unwrap();
        for (file, text) in [
            ("A.md", "first"),
            ("B.md", "second"),
            ("Nested/B.md", "occupied"),
        ] {
            fs::write(root.join(file), text).unwrap();
        }
        let edits = ["A.md", "B.md"]
            .into_iter()
            .map(|name| Edit {
                before: root.join(name),
                after: root.join("Nested").join(name),
                replacement: None,
            })
            .collect();
        assert!(commit(&root, edits).is_err());
        assert_eq!(fs::read_to_string(root.join("A.md")).unwrap(), "first");
        assert_eq!(fs::read_to_string(root.join("B.md")).unwrap(), "second");
        assert_eq!(
            fs::read_to_string(root.join("Nested/B.md")).unwrap(),
            "occupied"
        );
        assert!(!root.join("Nested/A.md").exists());
        assert!(!journal_dir(&root).exists());
        fs::remove_dir_all(root).unwrap();
    }
}
