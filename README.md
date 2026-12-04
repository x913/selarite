# Selarite

Selarite is a local desktop application for writing Markdown notes and studying topics. Notes live in a library on disk; an optional chat uses the current note as context.

The project is in early development. The application version in the project configuration is **0.2.0**.

## Current features

- Create a library, open an existing Selarite library, or clone one from Git. Libraries have one unified file tree for folders, notes, and task documents; the root or any folder's `+` menu creates a note, task, or subfolder.
- Create notes from templates and edit Markdown in a visual Milkdown editor. Changes are saved to the library; note metadata is edited separately from the document body.
- Organize notes using tags, sources, and links to subtopics. Open notes side by side in a split editor.
- Chat about the current note using OpenAI or an OpenAI-compatible provider. The chat history is saved locally for each note; the OpenAI provider also offers an optional web-search control.
- Open a task document from the unified tree to edit its sections and items in its own workspace. Each task document is refreshed independently, and MCP-created changes are reflected in the tree without resetting the current note or task unnecessarily.
- Search the whole library from one compact command: note, task, and phase titles use case-insensitive text; `tag:` searches note or task-item tags as you type (with an optional `#`), and `pid:` searches current or historic task codes including legacy padding.
- View library changes and recent commits, commit selected files, and push to GitHub from the Git panel.
- Create and edit memory flashcards for a note, then review due cards for one note or an entire folder tree using Again, Hard, Good, and Easy ratings.
- Draw on canvas from a note and save the editable Excalidraw scene together with an SVG preview.
- Connect an external MCP client to search notes, manage flashcards, and update the task dashboard.

## Current limitations

- MCP write access covers flashcards, task fields, task sections, and model-run telemetry on task items. Note content is read-only.
- Creating cards directly from the built-in note chat and reviewing all cards in the library are not implemented.
- The browser-only Vite preview is not a full desktop application: library access and other native operations require Tauri.

## Development

The application uses Tauri 2 and Rust for its desktop backend, with React, TypeScript, Astryx, and Milkdown for its interface.

Requirements: Node.js and npm, a Rust toolchain, Git, and the platform prerequisites for Tauri 2. The current desktop implementation includes macOS-specific behavior, such as Finder and Trash integration.

Install dependencies and start the desktop application:

```bash
npm install
npm run tauri dev
```

The development and build hooks copy Excalidraw's bundled fonts into the generated `public/excalidraw/fonts` directory; the generated directory is ignored by Git.

Start the browser-only interface preview:

```bash
npm run dev
```

Build the frontend or run the Rust tests:

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

## Library storage

A Selarite library is a folder with a `.localnotes` marker and a Git repository. Notes are stored as Markdown files in the library's folders. Note metadata is stored in the Markdown frontmatter, while the editor presents it separately.

In **Settings → Git**, set the library's `origin` to an SSH or HTTPS GitHub repository URL. For a new remote, create the empty repository on GitHub first. Select the files to commit, keep or edit the suggested message, and press **Commit**. **Push** sends local commits from the current branch to the corresponding branch on `origin` using the system Git credentials. Changes left out of a commit remain marked in the library tree.

The `.selarite` directory contains library data such as templates, tags, flashcards, and the task code ledger `.selarite/task-codes.json`; this ledger is tracked by Git alongside Markdown. Folder task prefixes are stored in `.selarite-task-prefix` marker files, also tracked by Git. Flashcards are stored by stable note ID under `.selarite/flashcards` and are tracked by Git. Its `index.json` is a derived index and is excluded from Git. A note's saved chat is stored alongside it in a `.chat.json` file. Recent library and LLM settings are stored in application preferences, outside the library.

Task documents are ordinary Markdown files anywhere in the library. Their TOML frontmatter has an explicit task discriminator, title, ordered sections, and section items with stable local IDs, user-facing codes such as `P1-001` (at least three serial digits; `P1-1000` is not truncated), priorities (`low`, `normal`, or `high`), statuses, tags, prerequisites, and optional `commits` entries (`url` plus optional `message`). A folder may set a project prefix; project codes then use the complete form `RC32-001` (prefix `RC`, section `32`, item `001`). Commits are ordered newest first. Existing five-digit codes such as `P1-00001` remain valid in Markdown and as pasted references, and are exposed canonically as `P1-001`. Explicit historic aliases (including old source-section IDs) remain searchable. Codes are retained across deletion and receive a new section-local serial when an item moves; old documents receive codes, the default `normal` priority, and an empty commits list compatibly on their first mutation. The document body and unknown frontmatter survive task mutations. Legacy files under `.selarite/tasks` are not included in the task-document API.
Task items may also contain `runs`, keyed by a stable `runId`. Each run stores optional model, cumulative duration in seconds, retained total tokens, and Codex usage counters. `inputTokens` includes cached reads and cache writes. `cachedInputTokens` is the read-hit component, `cacheWriteInputTokens` is reported separately, and `reasoningOutputTokens` is a subset of `outputTokens`. Missing counters remain unknown.

## MCP connection

Open **Settings → MCP** in Selarite to get the command and arguments for the active library. The executable runs the server over standard input and output:

```text
Selarite mcp --library <library-path>
```

Use the executable path supplied by the application when configuring an MCP client. Each connection operates on the library specified in its arguments.

Task MCP tools are document-scoped for mutations, with library-wide code lookup:

- `list_tasks` returns task-document paths, titles, revisions, and counts.
- `search_task_items({ code })` finds task items across the library by a complete current code or explicit historic alias (case-insensitive; legacy numeric padding is accepted). For example, `RC32-001` does not match `ZZ32-001`; `P1-001` may return multiple matching documents.
- `create_task({ parent_path, title })` creates a task document in an existing folder; use an empty `parent_path` for the library root.
- `read_task({ task_path })` returns the complete document, including sections, item IDs, user-facing item codes, priorities, fields, body, and revision.
- `add_task_section({ task_path, title, expected_revision })` adds an ordered section.
- `create_task_item({ task_path, section_id, title, status?, priority?, tags?, prerequisites?, expected_revision })` creates an item. Section and prerequisite references accept opaque IDs or user-facing codes.
- `update_task_item({ task_path, section_id, item_id, expected_revision, title?, status?, priority?, tags?, prerequisites? })` applies a partial item update; section/item and prerequisite references accept opaque IDs or user-facing codes, and omitted fields are preserved.
- `attach_task_commit({ task_path, section_id, item_id, url, message?, expected_revision })` attaches a repository commit link and returns the complete document with its new revision. URLs must be HTTP(S), contain no credentials, and identify a commit using `/commit/<id>`, `/commits/<id>`, or `/-/commit/<id>`; query parameters and fragments such as `?diff=split#diff` are preserved. This covers GitHub, GitLab, Bitbucket, and compatible self-hosted repository URLs. Commit identifiers are hexadecimal short/full IDs from 7 to 64 characters; a branch name such as `main` is rejected. Duplicate URLs are deduplicated and moved to the front.
- `record_task_run({ task_path, section_id, item_id, run_id, model?, duration_seconds?, total_tokens?, input_tokens?, cached_input_tokens?, cache_write_input_tokens?, output_tokens?, reasoning_output_tokens?, expected_revision })` records telemetry for one model run. Values are cumulative for that run. Retrying the same `run_id` updates only supplied fields, and omitted fields preserve values already stored for that run.
- `delete_task_item({ task_path, section_id, item_id, expected_revision })` and `delete_task_section({ task_path, section_id, expected_revision })` remove document content and return the new document.

For example, after `read_task` returns a current revision, record a run on item `RC1-001` like this:

```json
{
  "task_path": "Plans/Roadmap.md",
  "section_id": "RC1",
  "item_id": "RC1-001",
  "run_id": "run-2026-12-02-01",
  "model": "gpt-5",
  "duration_seconds": 42,
  "total_tokens": 18320,
  "expected_revision": "<revision from read_task>"
}
```

To identify work related to a task, use its code in the commit subject, for example `RC32-001 <description>`. The task MCP can link an existing commit. Library commits and pushes are available in **Settings → Git**.

Every mutation requires the latest revision returned by `read_task` or the preceding mutation. A revision conflict means another edit was saved; read the document again before retrying. Task MCP tools do not edit note text or the legacy task directory.

### Import a Codex turn

After a Codex turn completes, use its local session journal and the exact `turn_id` from the matching `task_started` and `task_complete` events. Preview the difference between the cumulative usage before and after that turn:

```sh
node scripts/record-codex-task-run.mjs \
  --transcript "$journal" --turn-id "$turn_id" --dry-run
```

Record the same turn against one task item using the executable path from **Settings → MCP**. The command reads the fresh task revision and uses a run ID derived from the turn ID, so repeating it for the same item updates the same entry.

```sh
node scripts/record-codex-task-run.mjs \
  --transcript "$journal" --turn-id "$turn_id" \
  --server "$selarite_executable" --library "$library" \
  --task-path "Plans/Roadmap.md" --section-id "RC1" --item-id "RC1-001"
```

Each import attributes the whole selected turn to the specified item. Import turns that were dedicated to that item. The collector checks the local JSONL format used by Codex 0.171.0-alpha.13.2 and requires a completed turn with a usable baseline and usage sample.

## Documentation

- [Flashcards implementation plan](docs/flashcards-plan.md)
