use super::*;
use uuid::Uuid;

struct Repository(PathBuf);

impl Repository {
    fn new(bare: bool) -> Self {
        let root = std::env::temp_dir().join(format!("selarite-git-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let repository = Self(root);
        if bare {
            repository.git(&["init", "--quiet", "--bare", "-b", "main"]);
        } else {
            repository.git(&["init", "--quiet", "-b", "main"]);
            repository.git(&["config", "user.name", "Selarite Tests"]);
            repository.git(&["config", "user.email", "test@example.invalid"]);
            repository.git(&["config", "commit.gpgsign", "false"]);
            repository.git(&["config", "core.hooksPath", ".git/selarite-test-hooks"]);
        }
        repository
    }

    fn git(&self, args: &[&str]) -> String {
        String::from_utf8(run(&self.0, args).unwrap()).unwrap()
    }

    fn write(&self, path: &str, content: &str) {
        fs::write(self.0.join(path), content).unwrap();
    }

    fn commit(&self, paths: &[&str]) {
        commit_paths(
            &self.0,
            &GitCommitInput {
                paths: paths.iter().map(|path| (*path).to_owned()).collect(),
                message: "Selected files".to_owned(),
            },
        )
        .unwrap();
    }
}

impl Drop for Repository {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn first_commit_and_later_rename_preserve_unchecked_index_entries() {
    let repo = Repository::new(false);
    let selected = "Новая [1].md";
    repo.write(selected, "selected");
    repo.write("unchecked file.md", "staged");
    repo.git(&["add", "--", "unchecked file.md"]);
    repo.commit(&[selected]);
    assert_eq!(
        repo.git(&["ls-tree", "--name-only", "-z", "HEAD"]),
        format!("{selected}\0")
    );
    assert_eq!(
        repo.git(&["diff", "--cached", "--name-only", "-z"]),
        "unchecked file.md\0"
    );

    let renamed = "Новое имя.md";
    repo.git(&["mv", "--", selected, renamed]);
    let statuses = changes(&repo.0).unwrap();
    let change = statuses
        .iter()
        .find(|change| change.path == renamed)
        .unwrap();
    assert_eq!(change.old_path.as_deref(), Some(selected));
    repo.commit(&[renamed]);
    assert_eq!(
        repo.git(&["ls-tree", "--name-only", "-z", "HEAD"]),
        format!("{renamed}\0")
    );
    assert_eq!(
        repo.git(&["diff", "--cached", "--name-only", "-z"]),
        "unchecked file.md\0"
    );

    repo.write(renamed, "edited");
    assert!(changes(&repo.0)
        .unwrap()
        .iter()
        .any(|change| change.path == renamed));
    repo.commit(&[renamed]);
    fs::remove_file(repo.0.join(renamed)).unwrap();
    repo.commit(&[renamed]);
    assert!(repo.git(&["ls-tree", "--name-only", "HEAD"]).is_empty());
    assert_eq!(
        repo.git(&["diff", "--cached", "--name-only"]),
        "unchecked file.md\n"
    );
}

#[test]
fn push_establishes_tracking_and_leaves_dirty_files_and_rejected_commits_intact() {
    let repo = Repository::new(false);
    let remote = Repository::new(true);
    repo.git(&["remote", "add", "origin", remote.0.to_str().unwrap()]);
    repo.write("committed.md", "first");
    repo.commit(&["committed.md"]);
    assert_eq!(tracking_counts(&repo.0, "main").unwrap(), None);

    repo.write("draft.md", "only local");
    push_to_origin(&repo.0).unwrap();
    assert_eq!(tracking_counts(&repo.0, "main").unwrap(), Some((0, 0)));
    assert_eq!(
        remote.git(&["rev-parse", "main"]),
        repo.git(&["rev-parse", "HEAD"])
    );
    assert_eq!(changes(&repo.0).unwrap()[0].path, "draft.md");

    repo.write("committed.md", "second");
    repo.commit(&["committed.md"]);
    assert_eq!(tracking_counts(&repo.0, "main").unwrap(), Some((1, 0)));
    push_to_origin(&repo.0).unwrap();
    assert_eq!(tracking_counts(&repo.0, "main").unwrap(), Some((0, 0)));

    let second_checkout = Repository::new(false);
    second_checkout.git(&["remote", "add", "origin", remote.0.to_str().unwrap()]);
    second_checkout.git(&["pull", "--ff-only", "origin", "main"]);
    second_checkout.write("remote-only.md", "other change");
    second_checkout.commit(&["remote-only.md"]);
    push_to_origin(&second_checkout.0).unwrap();

    repo.write("committed.md", "third");
    repo.commit(&["committed.md"]);
    let local_before = repo.git(&["rev-parse", "HEAD"]);
    assert!(push_to_origin(&repo.0).is_err());
    assert_eq!(repo.git(&["rev-parse", "HEAD"]), local_before);
    assert_eq!(changes(&repo.0).unwrap()[0].path, "draft.md");
    assert_ne!(remote.git(&["rev-parse", "main"]), local_before);
}

#[test]
fn validates_github_urls_and_replaces_explicit_push_destination() {
    assert!(validate_remote("git@github.com:example/library.git").is_ok());
    assert!(validate_remote("ssh://git@github.com/example/library.git").is_ok());
    assert!(validate_remote("https://github.com/example/library").is_ok());
    assert!(validate_remote("https://github.com/example/library?token=secret").is_err());
    assert!(validate_remote("ext::command").is_err());
    assert!(validate_remote("git@github.com:example/../evil").is_err());

    let repo = Repository::new(false);
    let path = repo.0.to_str().unwrap().to_owned();
    repo.write(".localnotes", r#"{"formatVersion":1,"libraryId":"test","displayName":"Test","createdAt":"2026-12-04T00:00:00Z"}"#);
    let url = "git@github.com:example/library.git";
    let initial = set_remote(
        path.clone(),
        GitRemoteInput {
            remote: url.to_owned(),
        },
    )
    .unwrap();
    assert_eq!(initial.remote.as_deref(), Some(url));
    repo.commit(&[".localnotes"]);
    repo.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    repo.git(&["config", TRACKING_DESTINATION, url]);
    assert!(overview_at(&repo.0, None).unwrap().has_upstream);
    repo.git(&[
        "config",
        "remote.origin.pushurl",
        "git@github.com:example/other.git",
    ]);
    let edited = set_remote(
        path,
        GitRemoteInput {
            remote: url.to_owned(),
        },
    )
    .unwrap();
    assert_eq!(edited.remote.as_deref(), Some(url));
    assert!(ref_exists(&repo.0, "refs/remotes/origin/main").unwrap());
    assert!(!edited.has_upstream);
}

#[cfg(unix)]
#[test]
fn failed_commit_does_not_stage_content_or_include_unchecked_paths() {
    use std::os::unix::fs::PermissionsExt;

    let repo = Repository::new(false);
    repo.write("initial.md", "initial");
    repo.commit(&["initial.md"]);
    let previous_head = repo.git(&["rev-parse", "HEAD"]);
    repo.write("unchecked.md", "content in the index");
    repo.git(&["add", "--", "unchecked.md"]);
    repo.write("selected.md", "not staged");
    let hooks = repo.0.join(".git/selarite-test-hooks");
    fs::create_dir(&hooks).unwrap();
    let hook = hooks.join("pre-commit");
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();

    assert!(commit_paths(
        &repo.0,
        &GitCommitInput {
            paths: vec!["selected.md".to_owned()],
            message: "Rejected commit".to_owned(),
        }
    )
    .is_err());
    assert_eq!(repo.git(&["rev-parse", "HEAD"]), previous_head);
    assert_eq!(
        repo.git(&["diff", "--cached", "--name-only"]),
        "unchecked.md\n"
    );
    assert!(changes(&repo.0)
        .unwrap()
        .iter()
        .any(|change| change.path == "selected.md"));
    fs::remove_file(hook).unwrap();
    repo.commit(&["selected.md"]);
    assert_eq!(
        repo.git(&["diff", "--cached", "--name-only"]),
        "unchecked.md\n"
    );
}
