import { Channel, invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { TaskDocument } from './TaskDashboard';
export type { TaskDocument } from './TaskDashboard';

export type LibrarySummary = {
  path: string;
  displayName: string;
  createdAt: string;
};

export type RecentLibrary = {
  path: string;
  displayName: string;
  lastOpenedAt: string;
};

export type LibraryInspection = {
  kind: 'valid' | 'notLibrary' | 'needsRepair';
  library: LibrarySummary | null;
};

export type StartupState = {
  activeLibrary: LibrarySummary | null;
  recentLibraries: RecentLibrary[];
};

export type LibraryEntry = {
  path: string;
  name: string;
  kind: 'folder' | 'note' | 'task';
  id?: string;
  children: LibraryEntry[];
};
export type WorkspaceSession = {
  collapsedFolders: string[];
  selectedPath: string | null;
  openPrimary: { kind: 'note' | 'task'; path: string } | null;
  sidebarScrollTop: number;
};
export type LibrarySearchResult = {
  kind: 'note' | 'task' | 'section' | 'item';
  path: string;
  title: string;
  sectionId?: string;
  itemId?: string;
  code?: string;
  documentTitle?: string;
  sectionTitle?: string;
};
export type RecentNote = { path: string; name: string };

export type NoteMetadata = {
  id: string;
  title: string;
  tags: string[];
  sources: SourceEntry[];
  subtopics: string[];
  created: string;
  updated: string;
};
export type SourceEntry = { title: string; source: string };
export type NoteSummary = { id: string; path: string; title: string; tags: string[]; brief: string; subtopics: string[] };
export type LinkTarget = { id: string; path: string; title: string; kind: 'note' | 'task' };
type DocumentMove = { path: string; kind: 'note' | 'task'; changedDocuments: string[] };

export type NoteDocument = { path: string; content: string; metadata: NoteMetadata };

export type NoteDrawing = { scene: string; svg: string };

export type GitOverview = {
  branch: string;
  remote: string | null;
  changes: { path: string; oldPath?: string | null; status: string }[];
  commits: { id: string; summary: string; authoredAt: string }[];
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  diff: string;
};

export type GitCommitInput = { paths: string[]; message: string };
export type GitMutationResult = { overview: GitOverview; message: string };

export type McpConnectionConfig = {
  command: string;
  args: string[];
  libraryPath: string;
  access: string;
};

export type Flashcard = {
  id: string;
  noteId: string;
  question: string;
  answer: string;
  createdAt: string;
  updatedAt: string;
  dueAt: string | null;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  lastRating: FlashcardRating | null;
};
export type FlashcardCollection = { formatVersion: number; noteId: string; revision: number; cards: Flashcard[] };
export type DueFlashcard = { card: Flashcard; notePath: string; noteTitle: string; collectionRevision: number };
export type FlashcardRating = 'again' | 'hard' | 'good' | 'easy';

export type LlmSettings = {
  provider: 'openai' | 'compatible';
  baseUrl: string;
  model: string;
  configured: boolean;
  apiKey: string;
};
export type LlmSettingsInput = Omit<LlmSettings, 'configured'> & { apiKey?: string };
export type LlmConnection = { settings: LlmSettings; models: string[] };
export type ChatMessage = { role: 'user' | 'assistant'; content: string; createdAt: string };
export type ChatSummary = { content: string; coveredMessages: number; createdAt: string };
export type NoteChat = { messages: ChatMessage[]; summary: ChatSummary | null; contextTokens: number | null };
type ChatStreamEvent = { event: 'delta'; content: string };

const inDesktopApp = () => '__TAURI_INTERNALS__' in window;

export async function getStartupState(): Promise<StartupState> {
  if (!inDesktopApp()) return { activeLibrary: null, recentLibraries: [] };
  return invoke<StartupState>('startup_state');
}

export async function inspectLibrary(path: string): Promise<LibraryInspection> {
  return invoke<LibraryInspection>('inspect_library', { path });
}

export async function openLibrary(path: string): Promise<LibrarySummary> {
  return invoke<LibrarySummary>('open_library', { path });
}

export async function createLibrary(parentPath: string, name: string): Promise<LibrarySummary> {
  return invoke<LibrarySummary>('create_library', { parentPath, name });
}

export async function cloneLibrary(repositoryUrl: string, parentPath: string, name: string): Promise<LibrarySummary> {
  return invoke<LibrarySummary>('clone_library', { repositoryUrl, parentPath, name });
}

export async function chooseFolder(title: string): Promise<string | null> {
  if (!inDesktopApp()) return null;
  const result = await open({ directory: true, multiple: false, title });
  return typeof result === 'string' ? result : null;
}

export async function getLibraryTree(path: string): Promise<LibraryEntry[]> {
  return invoke<LibraryEntry[]>('library_tree', { path });
}
export async function getWorkspaceSession(path: string): Promise<WorkspaceSession> {
  return invoke<WorkspaceSession>('workspace_session', { path });
}
export async function saveWorkspaceSession(path: string, session: WorkspaceSession): Promise<void> {
  return invoke<void>('save_workspace_session', { path, session });
}
export async function getRecentNotes(path: string): Promise<RecentNote[]> { return invoke<RecentNote[]>('recent_notes', { path }); }
export async function getNoteSummaries(path: string): Promise<NoteSummary[]> { return invoke<NoteSummary[]>('note_summaries', { path }); }
export async function getLibraryLinkTargets(path: string): Promise<LinkTarget[]> {
  return invoke<LinkTarget[]>('library_link_targets', { path });
}

export async function moveLibraryDocument(path: string, sourcePath: string, destinationFolder: string): Promise<DocumentMove> {
  return invoke<DocumentMove>('move_library_document', { path, sourcePath, destinationFolder });
}

export async function getLibraryTemplates(path: string): Promise<string[]> {
  return invoke<string[]>('library_templates', { path });
}

export async function createNote(path: string, parentPath: string, title: string, template: string): Promise<NoteDocument> {
  return invoke<NoteDocument>('create_note', { path, parentPath, title, template });
}

export async function createTask(path: string, parentPath: string, title: string): Promise<TaskDocument> {
  return invoke<TaskDocument>('create_task_document', { path, parentPath, title });
}

export async function readTask(path: string, taskPath: string): Promise<TaskDocument> {
  return invoke<TaskDocument>('get_task_document', { path, documentPath: taskPath });
}
export async function updateTaskMetadata(path: string, documentPath: string, metadata: Pick<TaskDocument, 'tags' | 'sources' | 'subtopics'>, expectedRevision: string): Promise<TaskDocument> {
  return invoke<TaskDocument>('update_task_metadata', { path, documentPath, ...metadata, expectedRevision });
}

export async function readNote(path: string, notePath: string): Promise<NoteDocument> {
  return invoke<NoteDocument>('read_note', { path, notePath });
}

export async function writeNote(path: string, notePath: string, content: string, metadata: NoteMetadata, preserveFilename = false): Promise<NoteDocument> {
  return invoke<NoteDocument>('write_note', { path, notePath, content, metadata, preserveFilename });
}

export async function loadNoteDrawing(path: string, notePath: string, drawingId: string): Promise<NoteDrawing> {
  return invoke<NoteDrawing>('load_note_drawing', { path, notePath, drawingId });
}
export async function saveNoteDrawing(path: string, notePath: string, drawingId: string, scene: string, svg: string): Promise<{ src: string }> {
  return invoke<{ src: string }>('save_note_drawing', { path, notePath, drawingId, scene, svg });
}
export async function getNoteDrawingPreview(path: string, notePath: string, drawingId: string): Promise<string> {
  return invoke<string>('get_note_drawing_preview', { path, notePath, drawingId });
}

export async function getGitOverview(path: string, notePath?: string): Promise<GitOverview> {
  return invoke<GitOverview>('git_overview', { path, notePath });
}
export async function commitLibraryChanges(path: string, input: GitCommitInput): Promise<GitMutationResult> {
  return invoke<GitMutationResult>('commit_library_changes', { path, input });
}
export async function setLibraryRemote(path: string, remote: string): Promise<GitOverview> {
  return invoke<GitOverview>('set_library_remote', { path, input: { remote } });
}
export async function pushLibrary(path: string): Promise<GitMutationResult> {
  return invoke<GitMutationResult>('push_library', { path });
}

export async function getMcpConnectionConfig(path: string): Promise<McpConnectionConfig> {
  return invoke<McpConnectionConfig>('mcp_connection_config', { path });
}

export async function getFlashcards(path: string, notePath: string): Promise<FlashcardCollection> { return invoke<FlashcardCollection>('list_flashcards', { path, notePath }); }
export async function createFlashcard(path: string, notePath: string, question: string, answer: string, expectedRevision: number): Promise<FlashcardCollection> { return invoke<FlashcardCollection>('create_flashcard', { path, notePath, question, answer, expectedRevision }); }
export async function updateFlashcard(path: string, notePath: string, cardId: string, question: string, answer: string, expectedRevision: number): Promise<FlashcardCollection> { return invoke<FlashcardCollection>('update_flashcard', { path, notePath, cardId, question, answer, expectedRevision }); }
export async function deleteFlashcard(path: string, notePath: string, cardId: string, expectedRevision: number): Promise<FlashcardCollection> { return invoke<FlashcardCollection>('delete_flashcard', { path, notePath, cardId, expectedRevision }); }
export async function getDueFlashcards(path: string, scopeKind: 'note' | 'folder', scopePath: string): Promise<DueFlashcard[]> { return invoke<DueFlashcard[]>('due_flashcards', { path, scopeKind, scopePath }); }
export async function reviewFlashcard(path: string, notePath: string, cardId: string, rating: FlashcardRating, expectedRevision: number): Promise<FlashcardCollection> { return invoke<FlashcardCollection>('review_flashcard', { path, notePath, cardId, rating, expectedRevision }); }

export async function renameNote(path: string, notePath: string, name: string): Promise<string> { return invoke<string>('rename_note', { path, notePath, name }); }
export async function renameTask(path: string, taskPath: string, name: string): Promise<string> { return invoke<string>('rename_task_document', { path, documentPath: taskPath, name }); }
export async function renameFolder(path: string, folderPath: string, name: string): Promise<string> { return invoke<string>('rename_folder', { path, folderPath, name }); }
export async function deleteNote(path: string, notePath: string): Promise<void> { return invoke<void>('delete_note', { path, notePath }); }
export async function deleteTask(path: string, taskPath: string): Promise<void> { return invoke<void>('delete_task_document', { path, documentPath: taskPath }); }
export async function deleteFolder(path: string, folderPath: string): Promise<void> { return invoke<void>('delete_folder', { path, folderPath }); }
export async function createFolder(path: string, parentPath: string, name: string): Promise<string> { return invoke<string>('create_folder', { path, parentPath, name }); }
export async function revealInFinder(path: string, entryPath: string): Promise<void> { return invoke<void>('reveal_in_finder', { path, entryPath }); }
export async function openTaskCommit(url: string): Promise<void> { return invoke<void>('open_task_commit', { url }); }
export async function openExternalUrl(url: string): Promise<void> { return invoke<void>('open_external_url', { url }); }
export async function getFolderTaskPrefix(path: string, folderPath: string): Promise<{ prefix: string | null; effectivePrefix: string }> {
  return invoke('get_folder_task_prefix', { path, folderPath });
}
export async function setFolderTaskPrefix(path: string, folderPath: string, prefix: string): Promise<{ prefix: string | null; effectivePrefix: string }> {
  return invoke('set_folder_task_prefix', { path, folderPath, prefix });
}
export async function searchLibraryEntries(path: string, query: string): Promise<LibrarySearchResult[]> {
  return invoke<LibrarySearchResult[]>('search_library_entries', { path, query });
}

export async function getLibraryTags(path: string): Promise<string[]> { return invoke<string[]>('library_tags', { path }); }
export async function createLibraryTag(path: string, name: string): Promise<string[]> { return invoke<string[]>('create_library_tag', { path, name }); }
export async function getLlmSettings(): Promise<LlmSettings> { return invoke<LlmSettings>('llm_settings'); }
export async function getLlmModels(): Promise<string[]> { return invoke<string[]>('llm_models'); }
export async function saveLlmSettings(settings: LlmSettingsInput): Promise<LlmSettings> { return invoke<LlmSettings>('save_llm_settings_command', { settings }); }
export async function testLlmConnection(settings: LlmSettingsInput): Promise<LlmConnection> { return invoke<LlmConnection>('test_llm_connection', { settings }); }
export async function getNoteChat(path: string, notePath: string): Promise<NoteChat> { return invoke<NoteChat>('note_chat', { path, notePath }); }
export async function clearNoteChat(path: string, notePath: string): Promise<NoteChat> { return invoke<NoteChat>('clear_note_chat', { path, notePath }); }
export async function countNoteContext(path: string, notePath: string, noteContent: string, model: string): Promise<NoteChat> { return invoke<NoteChat>('count_note_context', { path, notePath, noteContent, model }); }
export async function chatWithNote(path: string, notePath: string, noteContent: string, prompt: string, model: string, webSearch: boolean, onDelta: (delta: string) => void): Promise<NoteChat> {
  const onEvent = new Channel<ChatStreamEvent>();
  onEvent.onmessage = event => {
    if (event.event === 'delta') onDelta(event.content);
  };
  return invoke<NoteChat>('chat_with_note', { request: { path, notePath, noteContent, prompt, model, webSearch }, onEvent });
}
export async function summarizeNoteChat(path: string, notePath: string, noteContent: string, model: string): Promise<NoteChat> { return invoke<NoteChat>('summarize_note_chat', { path, notePath, noteContent, model }); }
