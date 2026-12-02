# Selarite

Selarite is a local desktop application for writing Markdown notes and studying topics. Notes live in a library on disk; an optional chat uses the current note as context.

The project is in early development. The application version in the project configuration is **0.2.0**.

## Current features

- Create a library, open an existing Selarite library, or clone one from Git. Libraries have a folder tree, recent notes, and note and folder actions.
- Create notes from templates and edit Markdown in a visual Milkdown editor. Changes are saved to the library; note metadata is edited separately from the document body.
- Organize notes using tags, sources, and links to subtopics. Open notes side by side in a split editor.
- Chat about the current note using OpenAI or an OpenAI-compatible provider. The chat history is saved locally for each note; the OpenAI provider also offers an optional web-search control.
- Open **Tasks** in the library sidebar to add upper-level sections and tasks. Each task can have its own ordered stages with completion checkboxes. Click a task row to edit its fields or change the status directly in the table. Use **+** beside **Tags** to find or create a task tag, then press Enter to attach it. Deleting a section requires confirmation and cascades only to that section's tasks; dependencies in remaining tasks are cleaned up automatically.
- View Git changes and recent commit history in the Git panel.
- Create and edit memory flashcards for a note, then review due cards for one note or an entire folder tree using Again, Hard, Good, and Easy ratings.
- Connect an external MCP client to search notes, manage flashcards, and update the task dashboard.

## Current limitations

- MCP write access covers flashcards, task fields, and task sections. Note content is read-only.
- Creating cards directly from the built-in note chat and reviewing all cards in the library are not implemented.
- The Git panel does not create commits or push changes. Use Git outside the application for these operations.
- The browser-only Vite preview is not a full desktop application: library access and other native operations require Tauri.

## Development

The application uses Tauri 2 and Rust for its desktop backend, with React, TypeScript, Astryx, and Milkdown for its interface.

Requirements: Node.js and npm, a Rust toolchain, Git, and the platform prerequisites for Tauri 2. The current desktop implementation includes macOS-specific behavior, such as Finder and Trash integration.

Install dependencies and start the desktop application:

```bash
npm install
npm run tauri dev
```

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

The `.selarite` directory contains library data such as templates, tags, and flashcards. Flashcards are stored by stable note ID under `.selarite/flashcards` and are tracked by Git. Its `index.json` is a derived index and is excluded from Git. A note's saved chat is stored alongside it in a `.chat.json` file. Recent library and LLM settings are stored in application preferences, outside the library.

Each task lives in a separate Markdown file such as `.selarite/tasks/P0-01.md`. Its TOML frontmatter stores the title, upper-level section, status, task tags, prerequisite task IDs, and the task's ordered `stages` (`title` and `done`). Missing `stages` in an older file is treated as an empty list. Section order is stored in `.selarite/tasks/phases.json` for compatibility with earlier libraries. Deleting a section removes only its task files and leaves an empty slot in that array so existing task IDs remain stable. Multi-file deletion is protected by the library lock and a recoverable transaction journal; the dashboard refreshes while open to pick up changes from other clients.

## MCP connection

Open **Settings → MCP** in Selarite to get the command and arguments for the active library. The executable runs the server over standard input and output:

```text
Selarite mcp --library <library-path>
```

Use the executable path supplied by the application when configuring an MCP client. Each connection operates on the library specified in its arguments.

For tasks, `list_tasks` returns the ordered sections and each task's ID, title, status, tags, dependencies, ordered `stages`, and revision. Use `add_task_phase` to add an upper-level section and `create_task` to create a task in it, optionally supplying `stages`. `update_task` accepts partial task fields, including `stages`; omitted fields keep their values. To mark a task complete, call `update_task` with its `id`, the latest `expected_revision`, and `status` set to `done`. A revision conflict means another edit was saved, so read the task again before applying further changes.

## Documentation

- [Flashcards implementation plan](docs/flashcards-plan.md)
