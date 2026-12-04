use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

static MUTATION: Mutex<()> = Mutex::new(());
const TRACKING_DESTINATION: &str = "remote.origin.selariteTrackingUrl";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    #[serde(skip)]
    untracked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitCommit {
    id: String,
    summary: String,
    authored_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitOverview {
    branch: String,
    remote: Option<String>,
    changes: Vec<GitChange>,
    commits: Vec<GitCommit>,
    ahead: usize,
    behind: usize,
    has_upstream: bool,
    diff: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitCommitInput {
    paths: Vec<String>,
    message: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct GitRemoteInput {
    remote: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct GitMutationResult {
    overview: GitOverview,
    message: String,
}

fn command(root: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command
        .current_dir(root)
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
        .env("GIT_TERMINAL_PROMPT", "0");
    command
}

fn checked_output(output: Output) -> Result<Vec<u8>, String> {
    if output.status.success() {
        return Ok(output.stdout);
    }
    let error = String::from_utf8_lossy(&output.stderr);
    if error.trim().is_empty() {
        return Err(format!("Git failed with {}.", output.status));
    }
    Err(error.trim().to_owned())
}

fn invoke(root: &Path, args: &[&str]) -> Result<Output, String> {
    command(root, args)
        .output()
        .map_err(|error| format!("Could not run Git: {error}"))
}

fn run(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    checked_output(invoke(root, args)?)
}

fn run_with_input(root: &Path, args: &[&str], input: &[u8]) -> Result<(), String> {
    let mut child = command(root, args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not run Git: {error}"))?;
    let written = child
        .stdin
        .take()
        .ok_or("Could not open Git input.")?
        .write_all(input);
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not finish Git: {error}"))?;
    checked_output(output)?;
    written.map_err(|error| format!("Could not send paths to Git: {error}"))
}

fn output_line(bytes: &[u8]) -> Result<&str, String> {
    let value = std::str::from_utf8(bytes).map_err(|_| "Git returned non-UTF-8 output.")?;
    Ok(value.strip_suffix('\n').unwrap_or(value))
}

fn root(path: &str) -> Result<PathBuf, String> {
    let root = super::search_library_root(path)?;
    let top = run(&root, &["rev-parse", "--show-toplevel"])?;
    let actual = fs::canonicalize(output_line(&top)?)
        .map_err(|error| format!("Could not resolve the Git repository root: {error}"))?;
    let expected = fs::canonicalize(root)
        .map_err(|error| format!("Could not resolve the library path: {error}"))?;
    if actual != expected {
        return Err("The selected folder is not the root of its Git repository.".to_owned());
    }
    Ok(expected)
}

fn parse_status(bytes: &[u8]) -> Result<Vec<GitChange>, String> {
    let mut records = bytes
        .strip_suffix(&[0])
        .unwrap_or(bytes)
        .split(|byte| *byte == 0);
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let mut changes = BTreeMap::<&str, GitChange>::new();
    while let Some(record) = records.next() {
        let record =
            std::str::from_utf8(record).map_err(|_| "A changed Git path is not valid UTF-8.")?;
        let (kind, rest) = record.split_once(' ').ok_or("Invalid Git status.")?;
        let (path, old_path, status, untracked) = match kind {
            "1" | "2" | "u" => {
                let mut fields = rest.splitn(
                    match kind {
                        "1" => 8,
                        "2" => 9,
                        _ => 10,
                    },
                    ' ',
                );
                let xy = fields.next().ok_or("Missing Git change status.")?;
                let path = fields.last().ok_or("Missing Git change path.")?;
                let old_path = if kind == "2" {
                    Some(
                        std::str::from_utf8(records.next().ok_or("Missing original Git path.")?)
                            .map_err(|_| "An original Git path is not valid UTF-8.")?,
                    )
                } else {
                    None
                };
                let status = match kind {
                    "2" => "R",
                    "u" => "U",
                    _ => xy.trim_matches('.'),
                };
                (path, old_path, status, false)
            }
            "?" => (rest, None, "A", true),
            _ => return Err("Unsupported Git status.".to_owned()),
        };
        if path.is_empty() || old_path == Some("") {
            return Err("Git returned an empty path.".to_owned());
        }
        if let Some(existing) = changes.get_mut(path) {
            if untracked && existing.status == "D" {
                existing.status = "M".to_owned();
            }
            existing.untracked |= untracked;
        } else {
            changes.insert(
                path,
                GitChange {
                    path: path.to_owned(),
                    old_path: old_path.map(str::to_owned),
                    status: status.to_owned(),
                    untracked,
                },
            );
        }
    }
    Ok(changes.into_values().collect())
}

fn changes(root: &Path) -> Result<Vec<GitChange>, String> {
    let output = run(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--renames",
        ],
    )?;
    parse_status(&output)
}

fn branch(root: &Path) -> Result<String, String> {
    let output = invoke(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    if output.status.code() == Some(1) {
        return Ok(String::new());
    }
    Ok(output_line(&checked_output(output)?)?.to_owned())
}

fn remote_urls(root: &Path) -> Result<Vec<String>, String> {
    let output = invoke(root, &["remote", "get-url", "--push", "--all", "origin"])?;
    if output.status.code() == Some(2) {
        return Ok(Vec::new());
    }
    let bytes = checked_output(output)?;
    Ok(output_line(&bytes)?.lines().map(str::to_owned).collect())
}

fn remote(root: &Path) -> Result<Option<String>, String> {
    let urls = remote_urls(root)?;
    Ok(match urls.as_slice() {
        [] => None,
        [url] => Some(url.clone()),
        _ => None,
    })
}

fn tracking_destination_matches(root: &Path, url: &str) -> Result<bool, String> {
    let output = invoke(root, &["config", "--local", "--get", TRACKING_DESTINATION])?;
    if output.status.code() == Some(1) {
        return Ok(true);
    }
    Ok(output_line(&checked_output(output)?)? == url)
}

fn tracking_ref(branch: &str) -> String {
    format!("refs/remotes/origin/{branch}")
}

fn ref_exists(root: &Path, reference: &str) -> Result<bool, String> {
    let output = invoke(root, &["rev-parse", "--verify", "--quiet", reference])?;
    if output.status.code() == Some(1) {
        return Ok(false);
    }
    checked_output(output)?;
    Ok(true)
}

fn tracking_counts(root: &Path, branch: &str) -> Result<Option<(usize, usize)>, String> {
    if branch.is_empty() || !ref_exists(root, "HEAD")? {
        return Ok(None);
    }
    let target = tracking_ref(branch);
    if !ref_exists(root, &target)? {
        return Ok(None);
    }
    let range = format!("{target}...HEAD");
    let result = run(root, &["rev-list", "--left-right", "--count", &range])?;
    let mut counts = output_line(&result)?.split_whitespace();
    let mut next_count = || {
        counts
            .next()
            .and_then(|count| count.parse().ok())
            .ok_or_else(|| "Git returned invalid tracking counts.".to_owned())
    };
    let behind = next_count()?;
    let ahead = next_count()?;
    Ok(Some((ahead, behind)))
}

fn overview_at(root: &Path, note_path: Option<String>) -> Result<GitOverview, String> {
    let changes = changes(root)?;
    let branch = branch(root)?;
    let remote = remote(root)?;
    let tracking = if let Some(url) = remote.as_deref() {
        if tracking_destination_matches(root, url)? {
            tracking_counts(root, &branch)?
        } else {
            None
        }
    } else {
        None
    };
    let (ahead, behind) = tracking.unwrap_or_default();
    let log = if ref_exists(root, "HEAD")? {
        run(root, &["log", "-12", "--format=%h%x1f%s%x1f%aI"])?
    } else {
        Vec::new()
    };
    let commits = String::from_utf8_lossy(&log)
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\x1f');
            Some(GitCommit {
                id: parts.next()?.to_owned(),
                summary: parts.next()?.to_owned(),
                authored_at: parts.next()?.to_owned(),
            })
        })
        .collect();
    let diff = if let Some(path) = note_path {
        super::safe_relative_path(&path)?;
        let bytes = run(root, &["--literal-pathspecs", "diff", "--", &path])?;
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        String::new()
    };
    Ok(GitOverview {
        branch,
        remote,
        changes,
        commits,
        ahead,
        behind,
        has_upstream: tracking.is_some(),
        diff,
    })
}

pub(crate) fn overview(path: String, note_path: Option<String>) -> Result<GitOverview, String> {
    overview_at(&root(&path)?, note_path)
}

fn validate_remote(value: &str) -> Result<&str, String> {
    let value = value.trim();
    let path = [
        "git@github.com:",
        "ssh://git@github.com/",
        "https://github.com/",
    ]
    .into_iter()
    .find_map(|prefix| value.strip_prefix(prefix));
    let valid = path
        .and_then(|path| path.split_once('/'))
        .is_some_and(|(owner, repo)| {
            !owner.is_empty()
                && owner
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                && !matches!(repo, "" | "." | "..")
                && repo
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        });
    valid
        .then_some(value)
        .ok_or_else(|| "Enter a GitHub SSH or HTTPS repository URL.".to_owned())
}

pub(crate) fn set_remote(path: String, input: GitRemoteInput) -> Result<GitOverview, String> {
    let _mutation = MUTATION.lock().map_err(|error| error.to_string())?;
    let root = root(&path)?;
    let url = validate_remote(&input.remote)?;
    let previous = remote_urls(&root)?;
    if previous.is_empty() {
        run(&root, &["remote", "add", "origin", url])?;
        run(&root, &["config", "--local", TRACKING_DESTINATION, ""])?;
    } else {
        if previous.as_slice() != [url] {
            // Remote-tracking refs may still describe the old repository until the next push.
            run(&root, &["config", "--local", TRACKING_DESTINATION, ""])?;
        }
        run(
            &root,
            &[
                "config",
                "--local",
                "--replace-all",
                "remote.origin.url",
                url,
            ],
        )?;
        let removed = invoke(
            &root,
            &["config", "--local", "--unset-all", "remote.origin.pushurl"],
        )?;
        if removed.status.code() != Some(5) {
            checked_output(removed)?;
        }
    }
    let effective = remote_urls(&root)?;
    if effective.as_slice() != [url] {
        return Err(
            "Git overrides the push URL. Review the origin and URL rewrite settings.".to_owned(),
        );
    }
    overview_at(&root, None)
}

fn require_normal_commit(root: &Path, changes: &[GitChange]) -> Result<(), String> {
    if branch(root)?.is_empty() {
        return Err("Check out a branch before committing library changes.".to_owned());
    }
    let paths = run(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "MERGE_HEAD",
            "--git-path",
            "CHERRY_PICK_HEAD",
            "--git-path",
            "REVERT_HEAD",
            "--git-path",
            "rebase-merge",
            "--git-path",
            "rebase-apply",
        ],
    )?;
    if changes.iter().any(|change| change.status == "U")
        || output_line(&paths)?
            .lines()
            .any(|path| Path::new(path).exists())
    {
        return Err(
            "Finish the Git merge, conflict resolution or rebase before committing files."
                .to_owned(),
        );
    }
    Ok(())
}

fn commit_paths(root: &Path, input: &GitCommitInput) -> Result<(), String> {
    let message = input.message.trim();
    if input.paths.is_empty() {
        return Err("Select at least one changed file.".to_owned());
    }
    if message.is_empty() {
        return Err("Enter a commit message.".to_owned());
    }
    let current = changes(root)?;
    require_normal_commit(root, &current)?;
    let mut paths = BTreeSet::new();
    let mut untracked = BTreeSet::new();
    for path in &input.paths {
        super::safe_relative_path(path)?;
        let entry = current
            .iter()
            .find(|change| &change.path == path)
            .filter(|_| {
                !path.ends_with('/')
                    && !fs::symlink_metadata(root.join(path)).is_ok_and(|value| value.is_dir())
            });
        let Some(entry) = entry else {
            return Err(format!(
                "Git change is unavailable: {path}. Refresh the selection and try again."
            ));
        };
        paths.insert(entry.path.as_str());
        if let Some(old_path) = &entry.old_path {
            paths.insert(old_path);
        }
        if entry.untracked {
            untracked.insert(entry.path.as_str());
        }
    }
    let write_paths = |paths: BTreeSet<&str>| -> Vec<u8> {
        paths
            .into_iter()
            .flat_map(|path| path.bytes().chain([0]))
            .collect()
    };
    if !untracked.is_empty() {
        run_with_input(
            root,
            &[
                "--literal-pathspecs",
                "add",
                "--intent-to-add",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &write_paths(untracked),
        )?;
    }
    // Git commits the named worktree paths and updates those same index entries atomically.
    // Intent-to-add entries contain no staged content and remain selectable if a hook rejects the commit.
    run_with_input(
        root,
        &[
            "--literal-pathspecs",
            "commit",
            "--only",
            "-m",
            message,
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ],
        &write_paths(paths),
    )
}

fn mutation_result(root: &Path, message: &str) -> Result<GitMutationResult, String> {
    let overview = overview_at(root, None)
        .map_err(|error| format!("{message} Could not refresh Git status: {error}"))?;
    Ok(GitMutationResult {
        overview,
        message: message.to_owned(),
    })
}

pub(crate) fn commit(path: String, input: GitCommitInput) -> Result<GitMutationResult, String> {
    let _mutation = MUTATION.lock().map_err(|error| error.to_string())?;
    let root = root(&path)?;
    commit_paths(&root, &input)?;
    mutation_result(&root, "Commit created locally.")
}

fn push_to_origin(root: &Path) -> Result<(), String> {
    let branch = branch(root)?;
    if branch.is_empty() || !ref_exists(root, "HEAD")? {
        return Err("Create a commit on a branch before pushing.".to_owned());
    }
    let config_key = format!("branch.{branch}.remote");
    let upstream = invoke(root, &["config", "--get", &config_key])?;
    let mut args = vec!["push", "--no-follow-tags", "--recurse-submodules=no"];
    if upstream.status.code() == Some(1) {
        args.push("--set-upstream");
    } else {
        checked_output(upstream)?;
    }
    let destination = format!("HEAD:refs/heads/{branch}");
    args.extend(["origin", &destination]);
    run(root, &args)?;
    Ok(())
}

pub(crate) fn push(path: String) -> Result<GitMutationResult, String> {
    let _mutation = MUTATION.lock().map_err(|error| error.to_string())?;
    let root = root(&path)?;
    let urls = remote_urls(&root)?;
    let [url] = urls.as_slice() else {
        return Err("Configure one GitHub push URL for origin.".to_owned());
    };
    validate_remote(url)?;
    push_to_origin(&root)?;
    run(&root, &["config", "--local", TRACKING_DESTINATION, url]).map_err(|error| {
        format!("Commits pushed. Could not store the tracking destination: {error}")
    })?;
    mutation_result(&root, "Commits pushed.")
}

#[cfg(test)]
mod tests;
