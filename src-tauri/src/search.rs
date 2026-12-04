use std::{
    cmp::Ordering,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;

use crate::{note_search_fields, search_library_root, tasks};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySearchEntry {
    pub kind: String,
    pub path: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_title: Option<String>,
}

#[derive(Clone, Debug)]
struct Candidate {
    entry: LibrarySearchEntry,
    rank: u8,
}

fn hidden_or_ignored(name: &str) -> bool {
    name.starts_with('.') || matches!(name, ".git" | ".selarite" | ".localnotes")
}

pub(super) fn collect_markdown(
    root: &Path,
    current: &Path,
    output: &mut Vec<PathBuf>,
    descend: &impl Fn(&Path) -> bool,
) -> Result<(), String> {
    let mut entries = fs::read_dir(current)
        .map_err(|error| format!("Could not read library files: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read a library entry: {error}"))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        if hidden_or_ignored(&name) {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect {name}: {error}"))?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            if descend(&path) { collect_markdown(root, &path, output, descend)?; }
        } else if file_type.is_file()
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            // Keep the root parameter explicit to make it clear this walker
            // never returns a path outside the selected library.
            if path.strip_prefix(root).is_ok() {
                output.push(path);
            }
        }
    }
    Ok(())
}

fn contains(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

fn tag_query(value: &str) -> Option<&str> {
    value
        .get(..4)
        .filter(|prefix| prefix.eq_ignore_ascii_case("tag:"))
        .map(|_| &value[4..])
        .map(str::trim)
        .map(|tag| tag.trim_start_matches('#').trim())
}

fn pid_query(value: &str) -> Option<&str> {
    value
        .get(..4)
        .filter(|prefix| prefix.eq_ignore_ascii_case("pid:"))
        .map(|_| &value[4..])
        .map(str::trim)
}

fn cmp_entries(left: &Candidate, right: &Candidate) -> Ordering {
    left.rank
        .cmp(&right.rank)
        .then_with(|| left.entry.kind.cmp(&right.entry.kind))
        .then_with(|| {
            left.entry
                .path
                .to_lowercase()
                .cmp(&right.entry.path.to_lowercase())
        })
        .then_with(|| left.entry.section_id.cmp(&right.entry.section_id))
        .then_with(|| left.entry.item_id.cmp(&right.entry.item_id))
        .then_with(|| {
            left.entry
                .title
                .to_lowercase()
                .cmp(&right.entry.title.to_lowercase())
        })
}

fn push_tag_match(
    matches: &mut Vec<Candidate>,
    tag_values: &[String],
    tag: &str,
    entry: LibrarySearchEntry,
) {
    let tag_lower = tag.to_lowercase();
    let rank = tag_values
        .iter()
        .filter_map(|value| {
            let normalized = value.trim_start_matches('#').trim().to_lowercase();
            if normalized == tag_lower {
                Some(0)
            } else if normalized.contains(&tag_lower) {
                Some(1)
            } else {
                None
            }
        })
        .min();
    if let Some(rank) = rank {
        matches.push(Candidate { entry, rank });
    }
}

#[tauri::command]
pub(crate) async fn search_library_entries(
    path: String,
    query: String,
) -> Result<Vec<LibrarySearchEntry>, String> {
    tokio::task::spawn_blocking(move || search_library_entries_sync(path, query))
        .await
        .map_err(|error| format!("Library search worker stopped: {error}"))?
}

fn search_library_entries_sync(
    path: String,
    query: String,
) -> Result<Vec<LibrarySearchEntry>, String> {
    let root = search_library_root(&path)?;
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let tag = tag_query(query);
    let pid = pid_query(query);
    if tag.is_some_and(str::is_empty) || pid.is_some_and(str::is_empty) {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    collect_markdown(&root, &root, &mut files, &|_| true)?;
    let mut matches = Vec::new();
    for file in files {
        let Ok(source) = fs::read_to_string(&file) else {
            continue;
        };
        let relative = file
            .strip_prefix(&root)
            .map_err(|_| "Search found a path outside the library.".to_owned())?;
        let relative_string = relative.to_string_lossy().into_owned();
        if tasks::is_task_document_candidate_source(&source) {
            let Ok(document) = tasks::parse_task_document_for_search(relative, &source) else {
                continue;
            };
            if let Some(tag) = tag {
                for section in &document.sections {
                    for item in &section.items {
                        push_tag_match(
                            &mut matches,
                            &item.tags,
                            tag,
                            LibrarySearchEntry {
                                kind: "item".to_owned(),
                                path: document.path.clone(),
                                title: item.title.clone(),
                                section_id: Some(section.id.clone()),
                                item_id: Some(item.id.clone()),
                                code: Some(item.code.clone()),
                                document_title: Some(document.title.clone()),
                                section_title: Some(section.title.clone()),
                            },
                        );
                    }
                }
            } else if let Some(pid) = pid {
                for section in &document.sections {
                    for item in &section.items {
                        if tasks::task_code_matches_for_search(pid, item, section) {
                            matches.push(Candidate {
                                entry: LibrarySearchEntry {
                                    kind: "item".to_owned(),
                                    path: document.path.clone(),
                                    title: item.title.clone(),
                                    section_id: Some(section.id.clone()),
                                    item_id: Some(item.id.clone()),
                                    code: Some(item.code.clone()),
                                    document_title: Some(document.title.clone()),
                                    section_title: Some(section.title.clone()),
                                },
                                rank: 0,
                            });
                        }
                    }
                }
            } else {
                if contains(&document.title, query) {
                    matches.push(Candidate {
                        entry: LibrarySearchEntry {
                            kind: "task".to_owned(),
                            path: relative_string.clone(),
                            title: document.title.clone(),
                            section_id: None,
                            item_id: None,
                            code: None,
                            document_title: None,
                            section_title: None,
                        },
                        rank: 0,
                    });
                }
                for section in &document.sections {
                    if contains(&section.title, query) {
                        matches.push(Candidate {
                            entry: LibrarySearchEntry {
                                kind: "section".to_owned(),
                                path: document.path.clone(),
                                title: section.title.clone(),
                                section_id: Some(section.id.clone()),
                                item_id: None,
                                code: None,
                                document_title: Some(document.title.clone()),
                                section_title: None,
                            },
                            rank: 0,
                        });
                    }
                }
            }
        } else {
            let fallback = file
                .file_stem()
                .and_then(|name| name.to_str())
                .unwrap_or("Untitled");
            let (title, tags) = note_search_fields(&source, fallback);
            if let Some(tag) = tag {
                push_tag_match(
                    &mut matches,
                    &tags,
                    tag,
                    LibrarySearchEntry {
                        kind: "note".to_owned(),
                        path: relative_string,
                        title,
                        section_id: None,
                        item_id: None,
                        code: None,
                        document_title: None,
                        section_title: None,
                    },
                );
            } else if pid.is_none() && contains(&title, query) {
                matches.push(Candidate {
                    entry: LibrarySearchEntry {
                        kind: "note".to_owned(),
                        path: relative_string,
                        title,
                        section_id: None,
                        item_id: None,
                        code: None,
                        document_title: None,
                        section_title: None,
                    },
                    rank: 0,
                });
            }
        }
    }
    matches.sort_by(cmp_entries);
    Ok(matches
        .into_iter()
        .map(|candidate| candidate.entry)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture_library() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "selarite-search-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".localnotes"), r#"{"formatVersion":1,"libraryId":"search-test","displayName":"Search test","createdAt":"2026-01-01T00:00:00Z"}"#).unwrap();
        fs::write(
            root.join("Note.md"),
            "---\ntitle: Physics note\ntags: [\"physics\", \"reading\"]\n---\n\n# Physics note\n",
        )
        .unwrap();
        fs::write(
            root.join("Plan.md"),
            r#"+++
kind = "task"
title = "Roadmap"

[[sections]]
id = "S01"
code = "P1"
title = "Build"

[[sections.items]]
id = "I01"
title = "Ship backend"
status = "planned"
code = "P1-001"
tags = ["backend"]
+++
# Roadmap
"#,
        )
        .unwrap();
        fs::create_dir_all(root.join("Topics/Deep")).unwrap();
        fs::write(
            root.join("Topics/Deep/Deep.md"),
            "---\ntitle: Deep physics\ntags: [\"physics\"]\n---\n",
        )
        .unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::write(
            root.join(".hidden/Secret.md"),
            "---\ntitle: Hidden physics\ntags: [\"physics\"]\n---\n",
        )
        .unwrap();
        fs::write(
            root.join("Broken.md"),
            "+++\nkind = \"task\"\ntitle = [not valid TOML\n+++\n",
        )
        .unwrap();
        fs::write(root.join("Unreadable.md"), [0xff, 0xfe, 0xfd]).unwrap();
        root
    }

    #[test]
    fn tag_query_trims_hash_and_pid_is_case_insensitive() {
        assert_eq!(tag_query("tag:#Physics"), Some("Physics"));
        assert_eq!(pid_query("PID:rc32-001"), Some("rc32-001"));
    }

    #[test]
    fn hidden_dirs_and_symlinks_are_not_search_inputs() {
        assert!(hidden_or_ignored(".drafts"));
        assert!(hidden_or_ignored(".git"));
        assert!(!hidden_or_ignored("Topics"));
    }

    #[test]
    fn searches_note_task_and_section_titles() {
        let root = fixture_library();
        let results =
            search_library_entries_sync(root.to_string_lossy().into_owned(), "build".into())
                .unwrap();
        assert_eq!(
            results
                .iter()
                .map(|result| result.kind.as_str())
                .collect::<Vec<_>>(),
            vec!["section"]
        );
        let results =
            search_library_entries_sync(root.to_string_lossy().into_owned(), "physics".into())
                .unwrap();
        assert_eq!(results[0].kind, "note");
        assert!(results
            .iter()
            .any(|result| result.path == "Topics/Deep/Deep.md"));
        assert!(!results.iter().any(|result| result.path.contains(".hidden")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn searches_tags_and_current_or_legacy_pid_codes() {
        let root = fixture_library();
        let results =
            search_library_entries_sync(root.to_string_lossy().into_owned(), "TaG:#back".into())
                .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].kind, "item");
        assert_eq!(results[0].code.as_deref(), Some("P1-001"));
        let results =
            search_library_entries_sync(root.to_string_lossy().into_owned(), "PiD:p1-00001".into())
                .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].item_id.as_deref(), Some("I01"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn empty_query_does_not_scan() {
        let root = fixture_library();
        assert!(
            search_library_entries_sync(root.to_string_lossy().into_owned(), "  ".into())
                .unwrap()
                .is_empty()
        );
        fs::remove_dir_all(root).unwrap();
    }
}
