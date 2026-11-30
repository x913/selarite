# Selarite

Selarite is a local desktop application for writing Markdown notes and studying topics. Notes live in a library on disk; an optional chat uses the current note as context.

The project is in early development. The application version in the project configuration is **0.1.0**.

## Current features

- Create a library, open an existing Selarite library, or clone one from Git. Libraries have a folder tree, recent notes, and note and folder actions.
- Create notes from templates and edit Markdown in a visual Milkdown editor. Changes are saved to the library; note metadata is edited separately from the document body.
- Organize notes using tags, sources, and links to subtopics. Open notes side by side in a split editor.
- Chat about the current note using OpenAI or an OpenAI-compatible provider. The chat history is saved locally for each note; the OpenAI provider also offers an optional web-search control.
- View Git changes and recent commit history in the Git panel.
- Connect an external MCP client to the selected library for read-only access: search, list and read notes, retrieve recent notes, and find related notes.

## Current limitations

- Flashcards and their review workflow are not implemented. See the [flashcards plan](docs/flashcards-plan.md).
- The MCP server is read-only; it cannot create or edit notes or cards.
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

The `.selarite` directory contains library data such as templates and tags. Its `index.json` is a derived index and is excluded from Git. A note's saved chat is stored alongside it in a `.chat.json` file. Recent library and LLM settings are stored in application preferences, outside the library.

## MCP connection

Open **Settings → MCP** in Selarite to get the command and arguments for the active library. The executable runs the server over standard input and output:

```text
Selarite mcp --library <library-path>
```

Use the executable path supplied by the application when configuring an MCP client. The server provides read-only access to the selected library.

## Documentation

- [Flashcards implementation plan](docs/flashcards-plan.md)
