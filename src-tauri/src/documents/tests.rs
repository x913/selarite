use super::*;
use crate::tasks::{self, TaskItem, TaskRun};
use crate::{chat_for_request, metadata_header, new_metadata, save_note_chat, write_note};

struct Library(PathBuf);
impl Library {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("selarite-move-test-{}", Uuid::new_v4()));
        fs::create_dir_all(path.join(".git")).unwrap();
        fs::write(
            path.join(".localnotes"),
            r#"{"formatVersion":1,"libraryId":"test","displayName":"Test","createdAt":""}"#,
        )
        .unwrap();
        Self(path)
    }
    fn put(&self, relative: &str, body: &str) {
        let file = self.0.join(relative);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, body).unwrap();
    }
    fn read(&self, relative: &str) -> String {
        fs::read_to_string(self.0.join(relative)).unwrap()
    }
    fn move_file(&self, source: &str, dest: &str) -> Result<MoveResult, String> {
        move_locked(&path_string(&self.0)?, source, dest)
    }
}
impl Drop for Library {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn saves_case_only_heading_change_and_keeps_note_identity() {
    let library = Library::new();
    let mut metadata = new_metadata("Tech specs").unwrap();
    let original_id = metadata.id.clone();
    library.put(
        "Tech specs.md",
        &format!("{}# Tech specs\n", metadata_header(&metadata)),
    );
    if !library.0.join("Tech Specs.md").exists() {
        return; // The two spellings are only aliases on case-insensitive volumes.
    }
    library.put("Tech specs.chat.json", r#"{"messages":[]}"#);
    let root = path_string(&library.0).unwrap();
    metadata.title = "Tech Specs".into();
    let content = "# Tech Specs\n\nSaved content.\n";
    let saved = write_note(
        root.clone(),
        "Tech specs.md".into(),
        content.into(),
        metadata,
        None,
    )
    .unwrap();

    let entries: HashSet<_> = fs::read_dir(&library.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert!(entries.contains(std::ffi::OsStr::new("Tech Specs.md")));
    assert!(entries.contains(std::ffi::OsStr::new("Tech Specs.chat.json")));
    assert!(!entries.contains(std::ffi::OsStr::new("Tech specs.md")));
    assert!(!entries.contains(std::ffi::OsStr::new("Tech specs.chat.json")));
    assert_eq!(saved.path, "Tech Specs.md");
    assert_eq!(saved.metadata.id, original_id);
    assert!(library.read(&saved.path).ends_with(content));
    assert_eq!(library.read("Tech Specs.chat.json"), r#"{"messages":[]}"#);
    let summaries = crate::indexed_summaries(&library.0).unwrap();
    assert_eq!(summaries[0].path, saved.path);
    assert_eq!(summaries[0].id, original_id);

    let renamed = crate::rename_note(root, saved.path, "tech specs".into()).unwrap();
    assert_eq!(renamed, "tech specs.md");
    assert_eq!(library.read("tech specs.chat.json"), r#"{"messages":[]}"#);
}

#[test]
fn saving_before_move_preserves_filename_when_heading_would_conflict() {
    let library = Library::new();
    let mut metadata = new_metadata("tech specs").unwrap();
    library.put(
        "tech specs.md",
        &format!("{}# tech specs\n", metadata_header(&metadata)),
    );
    let other = format!(
        "{}# New title\n",
        metadata_header(&new_metadata("New title").unwrap())
    );
    library.put("New title.md", &other);
    fs::create_dir(library.0.join("Destination")).unwrap();
    crate::rebuild_library_index(&library.0).unwrap();
    let other = library.read("New title.md");
    let root = path_string(&library.0).unwrap();
    let content = "# New title\n\nAn unsaved edit.\n";
    metadata.title = "New title".into();

    let ordinary_save = write_note(
        root.clone(),
        "tech specs.md".into(),
        content.into(),
        metadata.clone(),
        None,
    );
    assert_eq!(
        ordinary_save.unwrap_err(),
        "A note with this title already exists in this folder."
    );
    let saved = write_note(
        root.clone(),
        "tech specs.md".into(),
        content.into(),
        metadata,
        Some(true),
    )
    .unwrap();
    assert_eq!(saved.path, "tech specs.md");

    let moved = library.move_file(&saved.path, "Destination").unwrap();
    assert_eq!(moved.path, "Destination/tech specs.md");
    assert!(library.read(&moved.path).ends_with(content));
    assert_eq!(library.read("New title.md"), other);

    library.put("Destination/New title.md", &other);
    let edited = format!("{content}\nAnother edit.\n");
    let saved = write_note(
        root,
        moved.path.clone(),
        edited.clone(),
        saved.metadata,
        None,
    )
    .unwrap();
    assert_eq!(saved.path, moved.path);
    assert!(library.read(&saved.path).ends_with(&edited));
    assert_eq!(library.read("Destination/New title.md"), other);
}

#[test]
fn moves_note_and_conversation_updates_links_and_cache() {
    let library = Library::new();
    let id = new_metadata("A note").unwrap();
    let header = metadata_header(&id);
    let body = "# A note\n\n![diagram](../assets/diagrams/d.svg)\n[other](../Other.md#h)\n[external](https://host/x)\n[me](A%20note.md#h)\n";
    library.put("A/A note.md", &format!("{header}{body}"));
    library.put("A/A note.chat.json", "{\"messages\":[]}");
    let other = metadata_header(&new_metadata("Other").unwrap());
    library.put("Other.md", &format!("{other}[in](A/A%20note.md?x=1#id \"Title\")\n\n[ref]: <A/A note.md> 'Target'\n[ref]\n`[code](A/A%20note.md)`\n~~~md\n[example](A/A%20note.md)\n~~~\n"));
    library.put("assets/diagrams/d.svg", "<svg/>");
    // Create the same cache as an open library, then restore precise author formatting.
    crate::rebuild_library_index(&library.0).unwrap();
    library.put("A/A note.md", &format!("{header}{body}"));
    library.put("Other.md", &format!("{other}[in](A/A%20note.md?x=1#id \"Title\")\n\n[ref]: <A/A note.md> 'Target'\n[ref]\n`[code](A/A%20note.md)`\n~~~md\n[example](A/A%20note.md)\n~~~\n"));
    let (original_id, chat) = chat_for_request(&library.0, "A/A note.md").unwrap();
    fs::create_dir_all(library.0.join("B/Deep")).unwrap();
    let moved = library.move_file("A/A note.md", "B/Deep").unwrap();
    assert_eq!(moved.path, "B/Deep/A note.md");
    assert_eq!(moved.changed_documents, ["B/Deep/A note.md", "Other.md"]);
    assert_eq!(
        library.read("B/Deep/A note.md"),
        format!(
            "{header}{}",
            body.replace("../assets", "../../assets")
                .replace("../Other", "../../Other")
        )
    );
    let inbound = library.read("Other.md");
    assert!(inbound.contains("[in](B/Deep/A%20note.md?x=1#id \"Title\")"));
    assert!(inbound.contains("[ref]: <B/Deep/A%20note.md> 'Target'"));
    assert!(inbound.contains("`[code](A/A%20note.md)`\n~~~md\n[example](A/A%20note.md)\n~~~"));
    assert_eq!(library.read("B/Deep/A note.chat.json"), "{\"messages\":[]}");
    assert!(!library.0.join("A/A note.md").exists());
    library.put(
        "A/A note.md",
        &metadata_header(&new_metadata("Reused").unwrap()),
    );
    save_note_chat(&library.0, "A/A note.md", &original_id, &chat).unwrap();
    assert!(!library.0.join("A/A note.chat.json").exists());
    assert!(crate::indexed_summaries(&library.0)
        .unwrap()
        .iter()
        .any(|s| s.id == id.id && s.path == moved.path));
    assert!(link_targets(&library.0)
        .unwrap()
        .iter()
        .any(|t| t.id == id.id && t.path == moved.path));
}

#[test]
fn index_migrates_task_uuid_once_and_preserves_legacy_source() {
    let library = Library::new();
    let raw = "+++\r\n# keep this\r\ntype = 'task'\r\ntitle = 'Legacy'\r\n+++\r\n\r\nBody\r\n";
    library.put("Legacy.md", raw);
    let first = tasks::get_document(&library.0, "Legacy.md").unwrap();
    let id = Uuid::parse_str(&first.id).unwrap();
    assert_eq!(
        library.read("Legacy.md"),
        raw.replacen("+++\r\n", &format!("+++\r\nid = \"{id}\"\r\n"), 1)
    );
    assert_eq!(link_targets(&library.0).unwrap()[0].id, first.id);
    assert_eq!(
        tasks::get_document(&library.0, "Legacy.md")
            .unwrap()
            .revision,
        first.revision
    );
    let renamed = tasks::rename_document(&library.0, "Legacy.md", "Current").unwrap();
    fs::create_dir(library.0.join("Folder")).unwrap();
    library.move_file(&renamed, "Folder").unwrap();
    library.move_file("Folder/Current.md", "").unwrap();
    crate::rebuild_library_index(&library.0).unwrap();
    assert!(crate::indexed_summaries(&library.0).unwrap().is_empty());
    let target = &link_targets(&library.0).unwrap()[0];
    assert_eq!(
        (&target.id, target.path.as_str()),
        (&first.id, "Current.md")
    );
    assert!(target.kind == Kind::Task);
}

#[test]
fn conflicts_and_unsafe_paths_leave_originals_intact() {
    let library = Library::new();
    library.put("N.md", "document");
    library.put("N.chat.json", "conversation");
    library.put("folder/N.md", "occupied");
    assert!(library.move_file("N.md", "folder").is_err());
    fs::remove_file(library.0.join("folder/N.md")).unwrap();
    library.put("folder/N.chat.json", "occupied");
    assert!(library.move_file("N.md", "folder").is_err());
    assert_eq!(library.read("N.md"), "document");
    assert_eq!(library.read("N.chat.json"), "conversation");
    assert_eq!(library.read("folder/N.chat.json"), "occupied");
    for folder in ["../escape", ".git", ".hidden", "assets/diagrams"] {
        assert!(library.move_file("N.md", folder).is_err());
    }
    assert!(library.move_file("folder", "").is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("folder", library.0.join("linked")).unwrap();
        assert!(library.move_file("N.md", "linked").is_err());
        fs::remove_file(library.0.join("folder/N.chat.json")).unwrap();
        std::os::unix::fs::symlink("../N.chat.json", library.0.join("folder/N.chat.json")).unwrap();
        assert!(library.move_file("N.md", "folder").is_err());
    }
}

#[test]
fn cross_prefix_move_preserves_stored_task_history_and_mutations() {
    for (old, new) in [
        (None, Some("DB")),
        (Some("UI"), None),
        (Some("QA"), Some("OPS")),
    ] {
        let library = Library::new();
        fs::create_dir(library.0.join("old")).unwrap();
        fs::create_dir(library.0.join("new")).unwrap();
        if let Some(prefix) = old {
            tasks::set_task_prefix(&library.0, "old", prefix).unwrap();
        }
        if let Some(prefix) = new {
            tasks::set_task_prefix(&library.0, "new", prefix).unwrap();
        }
        let document = tasks::create_document(&library.0, "old", "Tasks").unwrap();
        Uuid::parse_str(&document.id).unwrap();
        let document = tasks::add_section(&library.0, &document.path, "One", None).unwrap();
        let doc = tasks::save_item(
            &library.0,
            &document.path,
            &document.sections[0].id,
            TaskItem {
                title: "First".into(),
                ..Default::default()
            },
            None,
        )
        .unwrap();
        let section = &doc.sections[0];
        let item = &section.items[0];
        let doc = tasks::record_task_run(
            &library.0,
            &doc.path,
            &section.id,
            &item.id,
            TaskRun {
                run_id: "history".into(),
                model: Some("local".into()),
                ..Default::default()
            },
            None,
        )
        .unwrap();
        let moved = library.move_file(&doc.path, "new").unwrap();
        let doc = tasks::get_document(&library.0, &moved.path).unwrap();
        assert_eq!(doc.id, document.id);
        assert_eq!(doc.sections[0].items[0].code, item.code);
        assert_eq!(doc.sections[0].items[0].uuid, item.uuid);
        let changed =
            tasks::add_section(&library.0, &doc.path, "Next", Some(&doc.revision)).unwrap();
        let kept = &changed.sections[0].items[0];
        assert_eq!(changed.sections[0].code, section.code);
        assert_eq!(kept.id, item.id);
        assert_eq!(kept.code, item.code);
        assert_eq!(kept.runs[0].run_id, "history");
        assert!(kept.aliases.is_empty());
        assert!(changed.sections[1].code.starts_with(new.unwrap_or("P")));
        let search = tasks::find_items_by_code(&library.0, &item.code).unwrap();
        assert_eq!(search[0].document_path, moved.path);
    }
}
