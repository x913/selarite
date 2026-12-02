import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@astryxdesign/core/Button';
import DOMPurify from 'dompurify';
import { ArrowUp, Check, ChevronDown, Columns2, FileText, FolderOpen, FolderPlus, GitBranch, Globe2, ListChecks, PanelLeftClose, PanelLeftOpen, PanelRightOpen, PanelTopClose, PanelTopOpen, PlugZap, Plus, Rows3, Save, Settings as SettingsIcon, X } from 'lucide-react';
import { marked } from 'marked';
import TaskWorkspace from './TaskWorkspace';
import { getTaskProgress } from './TaskDashboard';
import { TaskRunUsage } from './TaskRunUsage';
import PopoverSelect from './PopoverSelect';
import LibraryChooser from './LibraryChooser';
import { FlashcardEditorDock, FlashcardsPanel, ReviewSession, isFlashcardDraftDirty, type FlashcardDraft, type ReviewScope } from './Flashcards';
import MilkdownEditor, { type DrawingRequest, type LinkTarget } from './MilkdownEditor';
import LibrarySearch from './LibrarySearch';
import { chatWithNote, clearNoteChat, countNoteContext, createFlashcard, createFolder, createLibraryTag, createNote, createTask, deleteFolder, deleteNote, deleteTask, getFolderTaskPrefix, getGitOverview, getLibraryTags, getLibraryTemplates, getLibraryTree, getLlmModels, getLlmSettings, getMcpConnectionConfig, getNoteChat, getNoteSummaries, getRecentNotes, getStartupState, readNote, readTask, renameFolder, renameNote, renameTask, revealInFinder, saveLlmSettings, setFolderTaskPrefix, summarizeNoteChat, testLlmConnection, updateFlashcard, writeNote, loadNoteDrawing, saveNoteDrawing, getNoteDrawingPreview, type ChatMessage, type GitOverview, type LibraryEntry, type LibrarySearchResult, type LibrarySummary, type LlmSettings, type McpConnectionConfig, type NoteChat, type NoteDocument, type NoteMetadata, type NoteSummary, type RecentLibrary, type RecentNote, type SourceEntry, type TaskDocument } from './desktop';

const DrawingCanvas = lazy(() => import('./DrawingCanvas'));


type Panel = 'none' | 'details' | 'settings';
type DetailsTab = 'note' | 'cards' | 'chat';
type FileAction = { kind: 'rename' | 'renameFolder' | 'folder' | 'delete'; entry?: LibraryEntry; parentPath?: string };
type TaskFocusRequest = { documentPath: string; sectionId?: string; itemId?: string; token: number };
type PendingFlashcardAction = { kind: 'draft'; draft: FlashcardDraft } | { kind: 'note'; path: string } | { kind: 'task'; path: string; focusRequest?: TaskFocusRequest } | { kind: 'createNote'; title: string; template: string; parentPath: string } | { kind: 'createTask'; title: string; parentPath: string } | { kind: 'close' };

const OPENAI_MODEL_LABELS: Record<string, string> = {
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-6.2-astra': 'GPT-6.2 Astra',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'gpt-6.1-sol': 'GPT-6.1 Sol',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6-sol': 'GPT-6 Sol',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-5.6-sol': 'GPT-5.6 Sol',
  'gpt-5.6-terra': 'GPT-5.6 Terra',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
};

const displayModelName = (model: string, provider?: LlmSettings['provider']) => provider === 'openai' ? OPENAI_MODEL_LABELS[model] ?? model : model;


const documentTitle = (content: string) => {
  const first = content.split('\n').find(line => line.trim());
  if (!first) return undefined;
  if (/^#{1,3}\s*$/.test(first)) return undefined;
  const value = first.replace(/^#{1,3}\s+/, '').replace(/(\*\*|__|\*|_|`)/g, '').trim();
  if (!value) return undefined;
  if (value.length <= 100) return value;
  const shortened = value.slice(0, 100);
  return shortened.slice(0, shortened.lastIndexOf(' ')) || shortened;
};

const linkTargets = (summaries: NoteSummary[]): LinkTarget[] => summaries.map(note => ({ id: note.id, path: note.path, title: note.title }));

function NewItemPopover({ anchor, onNote, onTask, onFolder, onClose }: { anchor: HTMLElement | null; onNote: () => void; onTask: () => void; onFolder: () => void; onClose: () => void }) {
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const update = () => { const rect = anchor.getBoundingClientRect(); setPosition({ top: rect.bottom + 5, left: Math.max(8, Math.min(rect.left, window.innerWidth - 170)) }); };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [anchor]);
  useEffect(() => {
    const close = (event: PointerEvent) => { if (event.target instanceof Node && !menuRef.current?.contains(event.target) && !anchor?.contains(event.target)) onClose(); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [anchor, onClose]);
  return createPortal(<div ref={menuRef} className="new-item-popover" role="menu" style={{ top: position.top, left: position.left }}>
    <button type="button" role="menuitem" onClick={onNote}><FileText size={15} /><span>New note</span></button>
    <button type="button" role="menuitem" onClick={onTask}><ListChecks size={15} /><span>New task</span></button>
    <button type="button" role="menuitem" onClick={onFolder}><FolderPlus size={15} /><span>New folder</span></button>
  </div>, document.body);
}

function Tree({ entries, activePath, activeFolder, onOpen, onFolder, onContext, onCreate, level = 0 }: { entries: LibraryEntry[]; activePath?: string; activeFolder: string; onOpen: (path: string, kind?: LibraryEntry['kind']) => void; onFolder: (path: string) => void; onContext: (event: React.MouseEvent, entry: LibraryEntry) => void; onCreate?: (parentPath: string, kind: 'note' | 'task' | 'folder') => void; level?: number }) {
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [createOpen, setCreateOpen] = useState<string | null>(null);
  const [createAnchor, setCreateAnchor] = useState<HTMLElement | null>(null);
  return <>{entries.map(entry => entry.kind === 'folder' ? (
    <section className="tree-folder-group" key={entry.path}>
      <div className={`tree-folder ${activeFolder === entry.path ? 'active' : ''}`} style={{ paddingLeft: 4 + level * 16 }} onContextMenu={event => onContext(event, entry)}><button className="tree-folder-toggle" aria-label={collapsedFolders.has(entry.path) ? `Expand ${entry.name}` : `Collapse ${entry.name}`} onClick={() => setCollapsedFolders(current => { const next = new Set(current); if (next.has(entry.path)) next.delete(entry.path); else next.add(entry.path); return next; })}><ChevronDown className={collapsedFolders.has(entry.path) ? 'collapsed' : ''} size={15} /></button><button className="tree-folder-name" onClick={() => onFolder(entry.path)}><FolderOpen size={16} /><span>{entry.name}</span></button><span className="tree-add-wrap"><button className="tree-add" aria-label={`Create in ${entry.name}`} title={`Create in ${entry.name}`} onClick={event => { setCreateOpen(current => current === entry.path ? null : entry.path); setCreateAnchor(event.currentTarget); }}><Plus size={14} /></button>{createOpen === entry.path && <NewItemPopover anchor={createAnchor} onNote={() => { onCreate ? onCreate(entry.path, 'note') : dispatchTreeCreate(entry.path, 'note'); setCreateOpen(null); }} onTask={() => { onCreate ? onCreate(entry.path, 'task') : dispatchTreeCreate(entry.path, 'task'); setCreateOpen(null); }} onFolder={() => { onCreate ? onCreate(entry.path, 'folder') : dispatchTreeCreate(entry.path, 'folder'); setCreateOpen(null); }} onClose={() => setCreateOpen(null)} />}</span></div>
      {!collapsedFolders.has(entry.path) && <Tree entries={entry.children} activePath={activePath} activeFolder={activeFolder} onOpen={onOpen} onFolder={onFolder} onContext={onContext} onCreate={onCreate} level={level + 1} />}
    </section>
  ) : <button className={`tree-item ${activePath === entry.path ? 'active' : ''} ${entry.kind === 'task' ? 'task-entry' : ''}`} key={entry.path} style={{ paddingLeft: 12 + level * 16 }} onClick={() => { if (entry.kind === 'task') window.dispatchEvent(new CustomEvent('selarite-open-task', { detail: entry.path })); else onOpen(entry.path, entry.kind); }} onContextMenu={event => onContext(event, entry)}>{entry.kind === 'task' ? <ListChecks size={15} /> : <FileText size={15} />}<span>{entry.name}</span></button>)}</>;
}

const dispatchTreeCreate = (parentPath: string, kind: 'note' | 'task' | 'folder') => window.dispatchEvent(new CustomEvent('selarite-create', { detail: { parentPath, kind } }));
const findTreeEntry = (entries: LibraryEntry[], path: string): LibraryEntry | undefined => entries.reduce<LibraryEntry | undefined>((found, entry) => found ?? (entry.path === path ? entry : entry.kind === 'folder' ? findTreeEntry(entry.children, path) : undefined), undefined);

function NewNoteDialog({ templates, onCancel, onCreate }: { templates: string[]; onCancel: () => void; onCreate: (title: string, template: string) => void }) {
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState(templates.includes('Study topic') ? 'Study topic' : templates[0] ?? 'Blank note');
  return <div className="new-note-backdrop" role="presentation"><form className="new-note-dialog" onSubmit={event => { event.preventDefault(); if (title.trim()) onCreate(title, template); }}>
    <header><h1>New note</h1><Button label="Close" type="button" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /></header>
    <label><span>Title</span><input value={title} onChange={event => setTitle(event.target.value)} autoFocus /></label>
    <label><span>Template</span><PopoverSelect ariaLabel="Note template" value={template} placeholder="Choose template" options={templates.map(item => ({ value: item, label: item }))} onChange={setTemplate} /></label>
    <footer><Button label="Cancel" tooltip="Cancel" type="button" variant="secondary" size="sm" isIconOnly icon={<X size={16} />} onClick={onCancel} /><Button label="Create" tooltip="Create note" variant="primary" size="sm" type="submit" isIconOnly icon={<Check size={17} />} isDisabled={!title.trim()} /></footer>
  </form></div>;
}

function NewTaskDialog({ onCancel, onCreate }: { onCancel: () => void; onCreate: (title: string) => void }) {
  const [title, setTitle] = useState('');
  return <div className="new-note-backdrop" role="presentation"><form className="new-note-dialog" onSubmit={event => { event.preventDefault(); if (title.trim()) onCreate(title); }}>
    <header><h1>New task</h1><Button label="Close" type="button" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /></header>
    <label><span>Title</span><input value={title} onChange={event => setTitle(event.target.value)} autoFocus /></label>
    <footer><Button label="Cancel" tooltip="Cancel" type="button" variant="secondary" size="sm" isIconOnly icon={<X size={16} />} onClick={onCancel} /><Button label="Create" tooltip="Create task" variant="primary" size="sm" type="submit" isIconOnly icon={<Check size={17} />} isDisabled={!title.trim()} /></footer>
  </form></div>;
}

function FileActionDialog({ action, onCancel, onSubmit }: { action: FileAction; onCancel: () => void; onSubmit: (name?: string) => void }) {
  const [name, setName] = useState(action.kind === 'rename' || action.kind === 'renameFolder' ? action.entry?.name ?? '' : '');
  const submitRef = useRef<HTMLButtonElement>(null);
  const isDelete = action.kind === 'delete';
  const title = isDelete ? `Remove ${action.entry?.kind === 'folder' ? 'folder' : action.entry?.kind === 'task' ? 'task' : 'note'}` : action.kind === 'renameFolder' ? 'Rename folder' : action.kind === 'rename' ? `Rename ${action.entry?.kind === 'task' ? 'task' : 'note'}` : 'New folder';
  useEffect(() => { if (isDelete) submitRef.current?.focus(); }, [isDelete]);
  return <div className="new-note-backdrop" role="presentation"><form className="new-note-dialog" onSubmit={event => { event.preventDefault(); if (isDelete || name.trim()) onSubmit(name); }}>
    <header><h1>{title}</h1><Button label="Close" type="button" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /></header>
    {isDelete ? <p className="action-dialog-copy">Remove “{action.entry?.name}”? Non-empty folders and files are moved to the macOS Trash.</p> : <label><span>{action.kind === 'rename' ? action.entry?.kind === 'task' ? 'Task name' : 'File name' : 'Folder name'}</span><input value={name} onChange={event => setName(event.target.value)} autoFocus /></label>}
    <footer>{!isDelete && <Button label="Cancel" type="button" variant="secondary" size="sm" onClick={onCancel} />}<Button ref={submitRef} label={isDelete ? 'Remove' : action.kind === 'rename' || action.kind === 'renameFolder' ? 'Rename' : 'Create'} variant="primary" size="sm" type="submit" isDisabled={!isDelete && !name.trim()} /></footer>
  </form></div>;
}

function SubtopicPicker({ currentId, currentTags, existingIds, summaries, onAdd, onClose }: { currentId: string; currentTags: string[]; existingIds: string[]; summaries: NoteSummary[]; onAdd: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const subtopicsById = new Map(summaries.map(summary => [summary.id, summary.subtopics]));
  const reachesCurrent = (id: string, visited = new Set<string>()): boolean => {
    if (id === currentId) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    return (subtopicsById.get(id) ?? []).some(child => reachesCurrent(child, visited));
  };
  const candidates = summaries.filter(summary => summary.id !== currentId && !existingIds.includes(summary.id) && !reachesCurrent(summary.id));
  const suggestions = candidates.map(summary => ({ summary, shared: summary.tags.filter(tag => currentTags.includes(tag)) })).filter(item => item.shared.length).sort((left, right) => right.shared.length - left.shared.length || left.summary.title.localeCompare(right.summary.title));
  const results = query.trim() ? candidates.filter(summary => `${summary.title} ${summary.brief}`.toLowerCase().includes(query.trim().toLowerCase())).sort((left, right) => Number(right.title.toLowerCase().includes(query.toLowerCase())) - Number(left.title.toLowerCase().includes(query.toLowerCase())) || left.title.localeCompare(right.title)).slice(0, 8) : [];
  const item = (summary: NoteSummary, shared?: string[]) => <button key={summary.id} className="subtopic-result" onClick={() => onAdd(summary.id)}><strong>{summary.title}</strong>{shared?.length ? <span className="subtopic-match">{shared.map(tag => <em key={tag}>{tag}</em>)}</span> : summary.brief ? <span>{summary.brief}</span> : <span>{summary.path}</span>}</button>;
  return <div className="subtopic-picker-backdrop" role="presentation"><section className="subtopic-picker" role="dialog" aria-label="Add subtopic"><header><strong>Add subtopic</strong><Button label="Close" variant="ghost" size="sm" isIconOnly icon={<X size={16} />} onClick={onClose} /></header>{suggestions.length > 0 && <section><h2>Suggested by shared tags</h2>{suggestions.slice(0, 6).map(({ summary, shared }) => item(summary, shared))}</section>}<section><h2>Search notes</h2><input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Title or brief" />{query && <div className="subtopic-results">{results.length ? results.map(summary => item(summary)) : <span>No matching notes</span>}</div>}</section></section></div>;
}

function NoteDetails({ metadata, libraryPath, tags, summaries, notePath, onTags, onSave }: { metadata: NoteMetadata; libraryPath: string; tags: string[]; summaries: NoteSummary[]; notePath: string; onTags: (tags: string[]) => void; onSave: (metadata: NoteMetadata) => void }) {
  const [tagQuery, setTagQuery] = useState('');
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [sources, setSources] = useState<SourceEntry[]>(metadata.sources);
  const [editingSource, setEditingSource] = useState<number | null>(null);
  const [sourceDraft, setSourceDraft] = useState<SourceEntry | null>(null);
  const [newSource, setNewSource] = useState(false);
  const sourceEditorRef = useRef<HTMLDivElement>(null);
  const [subtopicPickerOpen, setSubtopicPickerOpen] = useState(false);
  const matches = tags.filter(tag => tag.toLowerCase().includes(tagQuery.toLowerCase()) && !metadata.tags.includes(tag));
  const addTag = async (name: string) => { const catalog = await createLibraryTag(libraryPath, name); onTags(catalog); onSave({ ...metadata, tags: [...metadata.tags, catalog.find(tag => tag.toLowerCase() === name.toLowerCase()) ?? name] }); setTagQuery(''); };
  const beginSourceEdit = (index: number, isNew = false) => { setEditingSource(index); setSourceDraft({ ...sources[index] }); setNewSource(isNew); };
  const cancelSourceEdit = () => { if (newSource && editingSource !== null) setSources(current => current.filter((_, index) => index !== editingSource)); setEditingSource(null); setSourceDraft(null); setNewSource(false); };
  const saveSourceEdit = () => {
    if (editingSource === null || !sourceDraft) return;
    const next = sources.map((source, index) => index === editingSource ? sourceDraft : source).filter(item => item.title || item.source);
    setSources(next);
    onSave({ ...metadata, sources: next });
    setEditingSource(null);
    setSourceDraft(null);
    setNewSource(false);
  };
  useEffect(() => {
    if (editingSource === null) return;
    const cancelOnOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !sourceEditorRef.current?.contains(event.target)) cancelSourceEdit();
    };
    window.addEventListener('mousedown', cancelOnOutsideClick);
    return () => window.removeEventListener('mousedown', cancelOnOutsideClick);
  }, [editingSource, newSource, sources, sourceDraft]);
  return <><div className="note-details">
    <div className="details-field"><div className="details-section-heading"><span>Tags</span><button className="add-source" type="button" aria-label="Add tag" title="Add tag" onClick={() => setTagInputOpen(true)}><Plus size={16} /></button></div><div className="tag-chips">{metadata.tags.map(tag => <button key={tag} type="button" onClick={() => onSave({ ...metadata, tags: metadata.tags.filter(value => value !== tag) })}>{tag}<X size={12} /></button>)}</div>{tagInputOpen && <><input value={tagQuery} autoFocus onChange={event => setTagQuery(event.target.value)} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') { event.preventDefault(); if (tagQuery.trim()) void addTag(tagQuery); setTagInputOpen(false); } }} placeholder="Add tag" />{tagQuery && <div className="tag-options">{matches.map(tag => <button key={tag} type="button" onClick={() => { void addTag(tag); setTagInputOpen(false); }}>{tag}</button>)}{!tags.some(tag => tag.toLowerCase() === tagQuery.trim().toLowerCase()) && <button type="button" onClick={() => { void addTag(tagQuery); setTagInputOpen(false); }}>+ Create “{tagQuery}”</button>}</div>}</>}</div>
    <div className="details-field"><div className="details-section-heading"><span>Subtopics</span><button className="add-source" aria-label="Add subtopic" title="Add subtopic" onClick={() => setSubtopicPickerOpen(true)}><Plus size={16} /></button></div>{metadata.subtopics.map(id => <div className="subtopic-item" key={id}><span>{summaries.find(summary => summary.id === id)?.title ?? 'Missing note'}</span><button aria-label={`Remove ${id}`} onClick={() => onSave({ ...metadata, subtopics: metadata.subtopics.filter(value => value !== id) })}><X size={14} /></button></div>)}</div>
    <div className="details-field"><div className="details-section-heading"><span>Sources</span><button className="add-source" type="button" aria-label="Add source" title="Add source" onClick={() => { const blank = { title: '', source: '' }; setSources(current => [...current, blank]); setEditingSource(sources.length); setSourceDraft(blank); setNewSource(true); }}><Plus size={16} /></button></div>{sources.map((item, index) => editingSource === index && sourceDraft ? <div className="source-fields" ref={sourceEditorRef} key={index}><input value={sourceDraft.title} placeholder="Title" autoFocus onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') { event.preventDefault(); saveSourceEdit(); } if (event.key === 'Escape') { event.preventDefault(); cancelSourceEdit(); } }} onChange={event => setSourceDraft(current => current ? { ...current, title: event.target.value } : current)} /><input value={sourceDraft.source} placeholder="Source" onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') { event.preventDefault(); saveSourceEdit(); } if (event.key === 'Escape') { event.preventDefault(); cancelSourceEdit(); } }} onChange={event => setSourceDraft(current => current ? { ...current, source: event.target.value } : current)} /></div> : <button className="source-item" type="button" key={index} onClick={() => beginSourceEdit(index)}>{item.title || item.source || 'Untitled source'}</button>)}</div>
    <div className="read-only-detail"><span>Created</span><strong>{metadata.created ? new Date(metadata.created).toLocaleString() : '—'}</strong></div>
    <div className="read-only-detail"><span>Last changed</span><strong>{metadata.updated ? new Date(metadata.updated).toLocaleString() : '—'}</strong></div>
  </div>{subtopicPickerOpen && <SubtopicPicker currentId={metadata.id} currentTags={metadata.tags} existingIds={metadata.subtopics} summaries={summaries} onAdd={id => { onSave({ ...metadata, subtopics: [...metadata.subtopics, id] }); setSubtopicPickerOpen(false); }} onClose={() => setSubtopicPickerOpen(false)} />}</>;
}

function McpSettings({ library, config }: { library: LibrarySummary; config: McpConnectionConfig | null }) {
  const [copied, setCopied] = useState(false);
  const connection = config && JSON.stringify({ mcpServers: { selarite: { command: config.command, args: config.args } } }, null, 2);
  const copyConfiguration = async () => {
    if (!connection) return;
    await navigator.clipboard.writeText(connection);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return <div className="note-details mcp-settings">
    <div className="mcp-status"><span>Access</span><strong>{config?.access ?? 'Loading…'}</strong></div>
    <div className="details-field"><span>Library</span><strong>{library.displayName}</strong><code>{config?.libraryPath ?? library.path}</code></div>
    <Button label={copied ? 'Copied' : 'Copy configuration'} variant="secondary" size="sm" onClick={() => void copyConfiguration()} isDisabled={!connection} />
    {connection && <pre className="mcp-config">{connection}</pre>}
  </div>;
}

function LlmSettingsPanel({ onError }: { onError: (message: string) => void }) {
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const loadModels = async () => {
    try { setModels(await getLlmModels()); }
    catch (reason) { onError(String(reason)); }
  };
  useEffect(() => { void getLlmSettings().then(current => { setSettings(current); setApiKey(current.apiKey); if (current.configured) void loadModels(); }).catch(reason => onError(String(reason))); }, [onError]);
  if (!settings) return <div className="empty-state"><strong>Loading LLM settings…</strong></div>;
  const save = async () => {
    setWorking(true); setStatus(null);
    try { const saved = await saveLlmSettings({ provider: settings.provider, baseUrl: settings.baseUrl, model: settings.model, apiKey }); setSettings(saved); setApiKey(saved.apiKey); if (saved.configured) await loadModels(); setStatus('Saved'); }
    catch (reason) { onError(String(reason)); }
    finally { setWorking(false); }
  };
  const test = async () => {
    setWorking(true); setStatus(null);
    try {
      const connection = await testLlmConnection({ provider: settings.provider, baseUrl: settings.baseUrl, model: settings.model, apiKey });
      setSettings(connection.settings); setModels(connection.models); setApiKey(connection.settings.apiKey); setStatus('Connection verified');
    }
    catch (reason) { onError(String(reason)); }
    finally { setWorking(false); }
  };
  const selectModel = async (model: string) => {
    const next = { ...settings, model };
    setSettings(next);
    try {
      const saved = await saveLlmSettings({ provider: next.provider, baseUrl: next.baseUrl, model, apiKey });
      setSettings(saved); setApiKey(saved.apiKey);
    } catch (reason) { onError(String(reason)); }
  };
  return <form className="note-details llm-settings" onSubmit={event => { event.preventDefault(); if (!working) void save(); }}>
    <label><span>Provider</span><PopoverSelect className="llm-popover-select" ariaLabel="LLM provider" value={settings.provider} placeholder="Choose provider" options={[{ value: 'openai', label: 'OpenAI' }, { value: 'compatible', label: 'OpenAI-compatible' }]} onChange={provider => { setModels([]); setSettings(current => current ? { ...current, provider: provider as LlmSettings['provider'], baseUrl: provider === 'openai' ? 'https://api.openai.com/v1' : current.baseUrl, model: '' } : current); }} /></label>
    <label><span>API key</span><input value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder="Enter API key" type="password" autoComplete="off" /></label>
    {settings.provider === 'compatible' && <label><span>API base URL</span><input value={settings.baseUrl} onChange={event => setSettings(current => current ? { ...current, baseUrl: event.target.value } : current)} placeholder="https://api.example.com/v1" /></label>}
    <label><span>Model</span><PopoverSelect className="llm-popover-select" ariaLabel="Default chat model" value={settings.model} placeholder={models.length ? 'Choose a model' : settings.configured ? 'Loading models…' : 'Save API key to load models'} heading={settings.provider === 'openai' ? 'Recommended models' : 'Available models'} disabled={!models.length} options={[...(settings.provider === 'compatible' && settings.model && !models.includes(settings.model) ? [{ value: settings.model, label: settings.model }] : []), ...models.map(model => ({ value: model, label: displayModelName(model, settings.provider) }))]} onChange={model => void selectModel(model)} /></label>
    <div className="llm-actions"><Button label="Save settings" type="submit" variant="ghost" size="sm" isIconOnly icon={<Save size={16} />} isDisabled={working} /><Button label="Test connection and refresh models" type="button" variant="primary" size="sm" isIconOnly icon={<PlugZap size={16} />} onClick={() => void test()} isDisabled={working || !settings.configured && !apiKey.trim()} /></div>
    {status && <span className="llm-status">{status}</span>}
  </form>;
}

function MarkdownMessage({ content }: { content: string }) {
  const html = DOMPurify.sanitize(marked.parse(content, { async: false, breaks: true, gfm: true }) as string);
  return <div className="chat-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

function NoteChatPanel({ libraryPath, document, onError }: { libraryPath: string; document: NoteDocument; onError: (message: string) => void }) {
  const [chat, setChat] = useState<NoteChat | null>(null);
  const [prompt, setPrompt] = useState('');
  const [llmSettings, setChatLlmSettings] = useState<LlmSettings | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [webSearch, setWebSearch] = useState(false);
  const [contextStale, setContextStale] = useState(true);
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [working, setWorking] = useState(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const latestContentRef = useRef(document.content);
  const countedContentRef = useRef(document.content);
  useEffect(() => {
    let cancelled = false;
    setChat(null); setContextStale(true);
    void Promise.all([getNoteChat(libraryPath, document.path), getLlmSettings()])
      .then(async ([loadedChat, settings]) => {
        if (cancelled) return;
        setChat(loadedChat); setChatLlmSettings(settings);
        let model = settings.provider === 'openai' && !OPENAI_MODEL_LABELS[settings.model] ? '' : settings.model;
        if (settings.configured) {
          try {
            const availableModels = await getLlmModels();
            if (cancelled) return;
            setModels(availableModels);
            model = availableModels.includes(model) ? model : availableModels[0] ?? '';
          }
          catch (reason) { if (!cancelled) onError(String(reason)); }
        }
        setSelectedModel(model);
        if (settings.provider === 'openai' && settings.configured && model) {
          const contentToCount = latestContentRef.current;
          const counted = await countNoteContext(libraryPath, document.path, contentToCount, model);
          if (!cancelled) {
            setChat(counted);
            countedContentRef.current = contentToCount;
            setContextStale(latestContentRef.current !== contentToCount);
          }
        } else {
          countedContentRef.current = latestContentRef.current;
          setContextStale(loadedChat.contextTokens == null);
        }
      })
      .catch(reason => { if (!cancelled) onError(String(reason)); });
    return () => { cancelled = true; };
  }, [document.path, libraryPath, onError]);
  useEffect(() => {
    latestContentRef.current = document.content;
    if (document.content !== countedContentRef.current) setContextStale(true);
  }, [document.content]);
  useEffect(() => { messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight }); }, [chat, pendingUser, streamingText, working]);
  const send = async () => {
    if (!prompt.trim() || working) return;
    const text = prompt.trim();
    const command = text.toLowerCase();
    if (command === '/clear' || command === '/compact') {
      setPrompt(''); setWorking(true);
      try {
        const updated = command === '/clear'
          ? await clearNoteChat(libraryPath, document.path)
          : await summarizeNoteChat(libraryPath, document.path, document.content, selectedModel);
        setChat(updated); setContextStale(true);
        if (llmSettings?.provider === 'openai') {
          try {
            const counted = await countNoteContext(libraryPath, document.path, document.content, selectedModel);
            setChat(counted);
            countedContentRef.current = document.content;
            setContextStale(latestContentRef.current !== document.content);
          } catch (reason) { onError(String(reason)); }
        }
      }
      catch (reason) { setPrompt(text); onError(String(reason)); }
      finally { setWorking(false); }
      return;
    }
    setPrompt(''); setPendingUser(text); setStreamingText(''); setWorking(true);
    try {
      const sentContent = document.content;
      const updated = await chatWithNote(libraryPath, document.path, sentContent, text, selectedModel, webSearch, delta => setStreamingText(current => current + delta));
      setChat(updated);
      countedContentRef.current = sentContent;
      setContextStale(updated.contextTokens == null || latestContentRef.current !== sentContent);
      setPendingUser(null); setStreamingText('');
    }
    catch (reason) { setPrompt(text); setPendingUser(null); setStreamingText(''); onError(String(reason)); }
    finally { setWorking(false); }
  };
  const model = selectedModel ? displayModelName(selectedModel, llmSettings?.provider) : 'Choose model';
  const formattedTokens = chat?.contextTokens == null ? null : chat.contextTokens >= 1000 ? `${(chat.contextTokens / 1000).toFixed(1)}k` : String(chat.contextTokens);
  const contextSize = !contextStale && formattedTokens !== null ? `${formattedTokens} tokens` : null;
  const hasConversation = Boolean(chat?.messages.length || pendingUser || streamingText);
  return <div className="note-chat">
    <div className="chat-messages" ref={messagesRef}>
      {!hasConversation && <div className="chat-empty">The current note is included as context.</div>}
      {chat?.messages.map((message: ChatMessage, index) => <article className={`chat-message ${message.role}`} key={`${message.createdAt}-${index}`}><MarkdownMessage content={message.content} /></article>)}
      {pendingUser && <article className="chat-message user pending"><MarkdownMessage content={pendingUser} /></article>}
      {pendingUser && <article className="chat-message assistant streaming">{streamingText ? <MarkdownMessage content={streamingText} /> : <span className="chat-stream-cursor" aria-label="Waiting for response" />}</article>}
    </div>
    <form className="chat-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      <input value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Ask about this note" />
      <footer><div className="chat-controls"><PopoverSelect className="chat-model-select" ariaLabel="Model for the next message" value={selectedModel} placeholder={model} heading="Recommended models" placement="top" menuWidth={250} disabled={working || !models.length} options={models.map(item => ({ value: item, label: displayModelName(item, llmSettings?.provider) }))} onChange={item => { setSelectedModel(item); setContextStale(true); }} /><button className={`chat-web-toggle ${webSearch ? 'active' : ''}`} type="button" aria-label={webSearch ? 'Disable web search' : 'Enable web search'} aria-pressed={webSearch} title={llmSettings?.provider === 'openai' ? webSearch ? 'Web search enabled' : 'Web search disabled' : 'Web search requires OpenAI'} disabled={working || llmSettings?.provider !== 'openai'} onClick={() => setWebSearch(current => !current)}><Globe2 size={15} /></button>{contextSize && <i>{contextSize}</i>}</div><Button label="Send" variant="primary" size="sm" type="submit" isIconOnly icon={<ArrowUp size={16} />} isDisabled={working || !prompt.trim() || !selectedModel} /></footer>
    </form>
  </div>;
}

function NotePane({ document, session, split, orientation, toolbarVisible, linkTargets: targets, summaries, onChange, onOpenLink, onDraw, resolveDrawingPreview, onClose, onOrientation, onToggleToolbar, style }: { document: NoteDocument; session: number; split: boolean; orientation: 'vertical' | 'horizontal'; toolbarVisible: boolean; linkTargets: LinkTarget[]; summaries: NoteSummary[]; onChange: (content: string) => void; onOpenLink: (path: string) => void; onDraw: (request: DrawingRequest) => void; resolveDrawingPreview: (drawingId: string) => Promise<string>; onClose?: () => void; onOrientation?: (orientation: 'vertical' | 'horizontal') => void; onToggleToolbar?: () => void; style?: React.CSSProperties }) {
  return <section className={`note-pane ${toolbarVisible ? '' : 'toolbar-hidden'}`} style={style}>{split && <header className="editor-pane-heading"><strong>{document.metadata.title || document.path.replace(/\.md$/, '')}</strong><span>{onToggleToolbar && <Button label={toolbarVisible ? 'Hide formatting toolbar' : 'Show formatting toolbar'} variant="ghost" size="sm" isIconOnly icon={toolbarVisible ? <PanelTopClose size={15} /> : <PanelTopOpen size={15} />} onClick={onToggleToolbar} />}{onOrientation && <><Button label="Split right" variant="ghost" size="sm" isIconOnly icon={<Columns2 size={15} />} onClick={() => onOrientation('vertical')} /><Button label="Split below" variant="ghost" size="sm" isIconOnly icon={<Rows3 size={15} />} onClick={() => onOrientation('horizontal')} /></>}{onClose && <Button label="Close split" variant="ghost" size="sm" isIconOnly icon={<X size={16} />} onClick={onClose} />}</span></header>}<MilkdownEditor key={session} content={document.content} notePath={document.path} resolveDrawingPreview={resolveDrawingPreview} onDraw={onDraw} linkTargets={targets} onChange={onChange} onOpenLink={id => { const target = targets.find(item => item.id === id); if (target) onOpenLink(target.path); }} /><section className="document-sources"><h2>Sources</h2>{document.metadata.sources.length ? <ul>{document.metadata.sources.map((item, index) => <li key={index}>{item.title || item.source}{item.title && item.source && ` ${item.source}`}</li>)}</ul> : <span>No sources</span>}<h2 className="subtopics-heading">Subtopics</h2>{document.metadata.subtopics.length ? <ul>{document.metadata.subtopics.map(id => { const target = summaries.find(summary => summary.id === id); return <li key={id}>{target ? <button className="document-subtopic" onClick={() => onOpenLink(target.path)}>{target.title}</button> : 'Missing note'}</li>; })}</ul> : <span>No subtopics</span>}</section></section>;
}

function FolderProperties({ libraryPath, folderPath, onClose, onSaved }: { libraryPath: string; folderPath: string; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState('');
  const [effective, setEffective] = useState('P');
  const [working, setWorking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const parentPath = folderPath.split('/').slice(0, -1).join('/');
  useEffect(() => {
    setLoaded(false);
    void Promise.all([getFolderTaskPrefix(libraryPath, folderPath), getFolderTaskPrefix(libraryPath, parentPath)])
      .then(([current, parent]) => { setValue(current.prefix ?? ''); setEffective(parent.effectivePrefix || 'P'); setLoaded(true); })
      .catch(reason => setError(String(reason)));
  }, [folderPath, libraryPath, parentPath]);
  const save = async () => {
    if (working) return;
    setWorking(true); setError('');
    try { const result = await setFolderTaskPrefix(libraryPath, folderPath, value.trim().toUpperCase()); setEffective(result.effectivePrefix || 'P'); onSaved(); onClose(); }
    catch (reason) { setError(String(reason)); }
    finally { setWorking(false); }
  };
  const previewPrefix = value.trim().toUpperCase() || effective || 'P';
  const sectionSuffix = folderPath.match(/(?:^|\/)(\d+)$/)?.[1] || '2';
  return <div className="new-note-backdrop" role="presentation"><form className="new-note-dialog folder-properties-dialog" role="dialog" aria-label="Folder properties" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }} onSubmit={event => { event.preventDefault(); void save(); }}><header><h1>Folder properties</h1><Button label="Close" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onClose} /></header><label><span>Task prefix</span><input aria-label="Task prefix" autoFocus value={value} placeholder="Inherited" onChange={event => setValue(event.target.value.replace(/[^a-z]/gi, '').slice(0, 12))} /><small>Clear to inherit from a parent. Preview: {previewPrefix}{sectionSuffix}-008</small></label>{error && <p className="workspace-error" role="alert">{error}</p>}<footer><Button label="Save" tooltip="Save" variant="primary" size="sm" isIconOnly icon={<Check size={16} />} type="submit" isDisabled={working || !loaded} /></footer></form></div>;
}

function Workspace({ library }: { library: LibrarySummary }) {
  const [task, setTask] = useState<TaskDocument | null>(null);
  const tasksOpen = Boolean(task);
  const navigationRef = useRef(0);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [recentOpen, setRecentOpen] = useState(true);
  const [panel, setPanel] = useState<Panel>('none');
  const [detailsTab, setDetailsTab] = useState<DetailsTab>('note');
  const [settingsTab, setSettingsTab] = useState<'git' | 'mcp' | 'llm'>('git');
  const [gitTab, setGitTab] = useState<'changes' | 'history'>('changes');
  const [tree, setTree] = useState<LibraryEntry[]>([]);
  const [recentNotes, setRecentNotes] = useState<RecentNote[]>([]);
  const [noteSummaries, setNoteSummaries] = useState<NoteSummary[]>([]);
  const [activeFolder, setActiveFolder] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<LibraryEntry | null>(null);
  const [templates, setTemplates] = useState<string[]>([]);
  const [libraryTags, setLibraryTags] = useState<string[]>([]);
  const [note, setNote] = useState<NoteDocument | null>(null);
  const [editorSession, setEditorSession] = useState(0);
  const [splitNote, setSplitNote] = useState<NoteDocument | null>(null);
  const [splitSession, setSplitSession] = useState(0);
  const [splitOrientation, setSplitOrientation] = useState<'vertical' | 'horizontal'>('vertical');
  const [splitRatio, setSplitRatio] = useState(50);
  const [primaryToolbarVisible, setPrimaryToolbarVisible] = useState(true);
  const [splitToolbarVisible, setSplitToolbarVisible] = useState(false);
  const documentAreaRef = useRef<HTMLElement>(null);
  const [rightPanelWidth, setRightPanelWidth] = useState(380);
  const [git, setGit] = useState<GitOverview | null>(null);
  const [mcpConfig, setMcpConfig] = useState<McpConnectionConfig | null>(null);
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newItemParent, setNewItemParent] = useState('');
  const [newItemPopover, setNewItemPopover] = useState<string | null>(null);
  const rootCreateAnchor = useRef<HTMLSpanElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [contextEntry, setContextEntry] = useState<{ entry: LibraryEntry; x: number; y: number } | null>(null);
  const [folderProperties, setFolderProperties] = useState<string | null>(null);
  const [taskFocusRequest, setTaskFocusRequest] = useState<TaskFocusRequest | null>(null);
  const [fileAction, setFileAction] = useState<FileAction | null>(null);
  const [reviewScope, setReviewScope] = useState<ReviewScope | null>(null);
  const [flashcardDraft, setFlashcardDraft] = useState<FlashcardDraft | null>(null);
  const [pendingFlashcardAction, setPendingFlashcardAction] = useState<PendingFlashcardAction | null>(null);
  const [flashcardWorking, setFlashcardWorking] = useState(false);
  const [flashcardRefreshVersion, setFlashcardRefreshVersion] = useState(0);
  const [drawing, setDrawing] = useState<{ request: DrawingRequest; notePath: string; scene: string | null; previousPanel: Panel } | null>(null);
  const flashcardDirty = flashcardDraft ? isFlashcardDraftDirty(flashcardDraft) : false;
  const availableLinkTargets = linkTargets(noteSummaries);
  const resolveDrawingPreview = useCallback((notePath: string, drawingId: string) => getNoteDrawingPreview(library.path, notePath, drawingId), [library.path]);
  const beginDrawing = useCallback(async (notePath: string, request: DrawingRequest) => {
    if (!note || (note.path !== notePath && splitNote?.path !== notePath)) return;
    const navigation = navigationRef.current;
    try {
      const loaded = request.existing ? await loadNoteDrawing(library.path, notePath, request.drawingId) : null;
      if (navigation !== navigationRef.current) return;
      setDrawing({ request, notePath, scene: loaded?.scene ?? request.initialScene, previousPanel: panel });
      setPanel('none');
    } catch (reason) { setError(String(reason)); }
  }, [library.path, note, panel, splitNote]);
  const finishDrawing = useCallback(async (scene: string, svg: string) => {
    if (!drawing) return;
    const active = note?.path === drawing.notePath ? note : splitNote?.path === drawing.notePath ? splitNote : null;
    if (!active) { setDrawing(null); return; }
    try {
      const saved = await saveNoteDrawing(library.path, drawing.notePath, drawing.request.drawingId, scene, svg);
      const markdown = await drawing.request.commit(saved.src);
      if (markdown !== undefined) {
        const persisted = await writeNote(library.path, active.path, markdown, active.metadata);
        setNote(current => current?.path === active.path ? persisted : current);
        setSplitNote(current => current?.path === active.path ? persisted : current);
        if (persisted.path !== active.path) return;
      }
      window.dispatchEvent(new CustomEvent('selarite-drawing-saved', { detail: { drawingId: drawing.request.drawingId, svg } }));
      setDrawing(null);
      setPanel(drawing.previousPanel);
    } catch (reason) { setError(String(reason)); }
  }, [drawing, library.path, note, splitNote]);
  const cancelDrawing = useCallback(() => { if (!drawing) return; setDrawing(null); setPanel(drawing.previousPanel); }, [drawing]);
  const refreshTree = useCallback(async () => { const [nextTree, nextRecent, nextSummaries] = await Promise.all([getLibraryTree(library.path), getRecentNotes(library.path), getNoteSummaries(library.path)]); setTree(nextTree); setRecentNotes(nextRecent); setNoteSummaries(nextSummaries); }, [library.path]);
  const refreshGit = useCallback(async () => setGit(await getGitOverview(library.path)), [library.path]);
  const saveNote = useCallback(async (document: NoteDocument) => {
    const title = documentTitle(document.content);
    const updatedDocument = title && title !== document.metadata.title ? { ...document, metadata: { ...document.metadata, title } } : document;
    const saved = await writeNote(library.path, updatedDocument.path, updatedDocument.content, updatedDocument.metadata);
    if (saved.path !== document.path) {
      setNote(current => current?.path === document.path ? saved : current);
      setSplitNote(current => current?.path === document.path ? saved : current);
      await refreshTree();
    }
    if (panel === 'settings' && settingsTab === 'git') await refreshGit();
  }, [library.path, panel, refreshGit, refreshTree, settingsTab]);

  useEffect(() => { void Promise.all([refreshTree(), getLibraryTemplates(library.path).then(setTemplates), getLibraryTags(library.path).then(setLibraryTags)]).catch(reason => setError(String(reason))); }, [library.path, refreshTree]);
  useEffect(() => {
    const onTreeCreate = (event: Event) => {
      const detail = (event as CustomEvent<{ parentPath: string; kind: 'note' | 'task' | 'folder' }>).detail;
      if (!detail) return;
      setNewItemParent(detail.parentPath);
      if (detail.kind === 'note') setNewNoteOpen(true);
      else if (detail.kind === 'task') setNewTaskOpen(true);
      else setFileAction({ kind: 'folder', parentPath: detail.parentPath });
    };
    window.addEventListener('selarite-create', onTreeCreate);
    return () => window.removeEventListener('selarite-create', onTreeCreate);
  }, []);
  useEffect(() => {
    const onTaskOpen = (event: Event) => { const path = (event as CustomEvent<string>).detail; if (path) void openTask(path); };
    window.addEventListener('selarite-open-task', onTaskOpen);
    return () => window.removeEventListener('selarite-open-task', onTaskOpen);
  }, [task, flashcardDirty]);
  useEffect(() => {
    const syncExternal = () => { if (!document.hidden) void refreshTree().catch(reason => setError(String(reason))); };
    window.addEventListener('focus', syncExternal);
    document.addEventListener('visibilitychange', syncExternal);
    const timer = window.setInterval(syncExternal, 4000);
    return () => { window.removeEventListener('focus', syncExternal); document.removeEventListener('visibilitychange', syncExternal); window.clearInterval(timer); };
  }, [refreshTree]);
  useEffect(() => { if (panel === 'settings' && settingsTab === 'git') void refreshGit().catch(reason => setError(String(reason))); }, [panel, refreshGit, settingsTab]);
  useEffect(() => { if (panel === 'settings' && settingsTab === 'mcp') void getMcpConnectionConfig(library.path).then(setMcpConfig).catch(reason => setError(String(reason))); }, [library.path, panel, settingsTab]);
  useEffect(() => {
    if (!contextEntry) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('.context-menu')) setContextEntry(null);
    };
    window.addEventListener('mousedown', closeOnOutsideClick);
    return () => window.removeEventListener('mousedown', closeOnOutsideClick);
  }, [contextEntry]);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => void saveNote(note).catch(reason => setError(String(reason))), 500);
    return () => window.clearTimeout(timer);
  }, [note, saveNote]);
  useEffect(() => {
    if (!splitNote) return;
    const timer = window.setTimeout(() => void saveNote(splitNote).catch(reason => setError(String(reason))), 500);
    return () => window.clearTimeout(timer);
  }, [splitNote, saveNote]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's' || !note || task) return;
      event.preventDefault();
      void saveNote(note).catch(reason => setError(String(reason)));
      if (splitNote) void saveNote(splitNote).catch(reason => setError(String(reason)));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [note, saveNote, splitNote, task]);

  const loadNote = async (path: string) => {
    const request = ++navigationRef.current;
    if (drawing) { setPanel(drawing.previousPanel); setDrawing(null); }
    setSelectedEntry({ path, name: path.split('/').pop()?.replace(/\.md$/, '') ?? 'Untitled', kind: 'note', children: [] });
    setActiveFolder(path.split('/').slice(0, -1).join('/'));
    setTask(null);
    if (note?.path === path) return;
    try {
      const loaded = await readNote(library.path, path);
      if (request !== navigationRef.current) return;
      setNote(loaded);
      setEditorSession(current => current + 1);
    } catch (reason) { if (request === navigationRef.current) setError(String(reason)); }
  };
  const loadTask = async (path: string) => {
    const request = ++navigationRef.current;
    if (drawing) { setPanel(drawing.previousPanel); setDrawing(null); }
    setSelectedEntry({ path, name: path.split('/').pop()?.replace(/\.md$/, '') ?? 'Untitled', kind: 'task', children: [] });
    setActiveFolder(path.split('/').slice(0, -1).join('/'));
    try { const loaded = await readTask(library.path, path); if (request !== navigationRef.current) return; setTask(loaded); setSelectedEntry(current => current?.path === path ? { ...current, name: loaded.title } : current); } catch (reason) { if (request === navigationRef.current) setError(String(reason)); }
  };
  const openNote = async (path: string, kind?: LibraryEntry['kind']) => {
    if (kind === 'task') { await openTask(path); return; }
    if (note?.path === path && !task) return;
    if (flashcardDirty) {
      setPendingFlashcardAction({ kind: 'note', path });
      return;
    }
    setFlashcardDraft(null);
    setPendingFlashcardAction(null);
    await loadNote(path);
  };
  const openTask = async (path: string, preserveFocus = false, focusRequest?: TaskFocusRequest) => {
    if (!preserveFocus) setTaskFocusRequest(null);
    if (focusRequest) setTaskFocusRequest(focusRequest);
    if (task?.path === path) return;
    if (flashcardDirty) { setPendingFlashcardAction({ kind: 'task', path, focusRequest }); return; }
    setFlashcardDraft(null); setPendingFlashcardAction(null); await loadTask(path);
  };
  const openSearchResult = (result: LibrarySearchResult) => {
    if (result.kind === 'note') { void openNote(result.path); return; }
    if (result.kind === 'task') { void openTask(result.path); return; }
    const focusRequest: TaskFocusRequest = { documentPath: result.path, sectionId: result.sectionId, itemId: result.itemId, token: Date.now() + Math.random() };
    void openTask(result.path, true, focusRequest);
  };
  const openEntry = (path: string, kind: LibraryEntry['kind']) => { if (kind === 'task') void openTask(path); else if (kind === 'note') void openNote(path); };
  const openPath = async (path: string) => { const entry = findTreeEntry(tree, path); if (entry?.kind === 'task') await openTask(path); else await openNote(path, entry?.kind); };
  const openInSplit = async (path: string) => { if (path === note?.path) return; try { setSplitNote(await readNote(library.path, path)); setPrimaryToolbarVisible(false); setSplitToolbarVisible(false); setSplitSession(current => current + 1); } catch (reason) { setError(String(reason)); } };
  const startSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const area = documentAreaRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    const axisSize = splitOrientation === 'vertical' ? rect.width : rect.height;
    const axisStart = splitOrientation === 'vertical' ? rect.left : rect.top;
    const updateRatio = (pointerEvent: PointerEvent) => {
      const position = splitOrientation === 'vertical' ? pointerEvent.clientX : pointerEvent.clientY;
      setSplitRatio(Math.max(20, Math.min(80, ((position - axisStart) / axisSize) * 100)));
    };
    const stopResize = () => {
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', updateRatio);
      window.removeEventListener('pointerup', stopResize);
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', updateRatio);
    window.addEventListener('pointerup', stopResize, { once: true });
  };
  const performCreateNewNote = async (title: string, template: string, parentPath = activeFolder) => { try { const created = await createNote(library.path, parentPath, title, template); setTask(null); setNote(created); setSelectedEntry({ path: created.path, name: created.metadata.title, kind: 'note', children: [] }); setActiveFolder(parentPath); setEditorSession(current => current + 1); setNewNoteOpen(false); await refreshTree(); if (panel === 'settings' && settingsTab === 'git') await refreshGit(); } catch (reason) { setError(String(reason)); } };
  const performCreateNewTask = async (title: string, parentPath = activeFolder) => { try { const created = await createTask(library.path, parentPath, title); setNewTaskOpen(false); await refreshTree(); await loadTask(created.path); } catch (reason) { setError(String(reason)); } };
  const continueFlashcardAction = (action: PendingFlashcardAction, savedRevision?: number, savedNotePath?: string) => {
    setPendingFlashcardAction(null);
    if (action.kind === 'draft') {
      setFlashcardDraft(savedRevision !== undefined && action.draft.notePath === savedNotePath ? { ...action.draft, revision: savedRevision } : action.draft);
      return;
    }
    setFlashcardDraft(null);
    if (action.kind === 'note') void loadNote(action.path);
    if (action.kind === 'task') { if (action.focusRequest) setTaskFocusRequest(action.focusRequest); void loadTask(action.path); }
    if (action.kind === 'createNote') void performCreateNewNote(action.title, action.template, action.parentPath);
    if (action.kind === 'createTask') void performCreateNewTask(action.title, action.parentPath);
  };
  const requestFlashcardDraft = (draft: FlashcardDraft) => {
    const sameTarget = flashcardDraft?.notePath === draft.notePath && flashcardDraft.card?.id === draft.card?.id && Boolean(flashcardDraft.card) === Boolean(draft.card);
    if (sameTarget) return;
    if (flashcardDirty) {
      setPendingFlashcardAction({ kind: 'draft', draft });
      return;
    }
    setPendingFlashcardAction(null);
    setFlashcardDraft(draft);
  };
  const requestCloseFlashcardEditor = () => {
    if (flashcardDirty) setPendingFlashcardAction({ kind: 'close' });
    else setFlashcardDraft(null);
  };
  const saveFlashcardDraft = async () => {
    if (!flashcardDraft || flashcardWorking || !flashcardDraft.question.trim() || !flashcardDraft.answer.trim()) return;
    setFlashcardWorking(true);
    try {
      const saved = flashcardDraft.card
        ? await updateFlashcard(library.path, flashcardDraft.notePath, flashcardDraft.card.id, flashcardDraft.question, flashcardDraft.answer, flashcardDraft.revision)
        : await createFlashcard(library.path, flashcardDraft.notePath, flashcardDraft.question, flashcardDraft.answer, flashcardDraft.revision);
      setFlashcardRefreshVersion(current => current + 1);
      if (pendingFlashcardAction) continueFlashcardAction(pendingFlashcardAction, saved.revision, flashcardDraft.notePath);
      else setFlashcardDraft(null);
    } catch (reason) { setError(String(reason)); }
    finally { setFlashcardWorking(false); }
  };
  const discardFlashcardChanges = () => {
    if (!pendingFlashcardAction) return;
    continueFlashcardAction(pendingFlashcardAction);
  };
  const createNewNote = (title: string, template: string, parentPath = activeFolder) => {
    setNewNoteOpen(false);
    if (flashcardDirty) {
      setPendingFlashcardAction({ kind: 'createNote', title, template, parentPath });
      return;
    }
    setFlashcardDraft(null);
    void performCreateNewNote(title, template, parentPath);
  };
  const createNewTask = (title: string, parentPath = activeFolder) => {
    setNewTaskOpen(false);
    if (flashcardDirty) { setPendingFlashcardAction({ kind: 'createTask', title, parentPath }); return; }
    setFlashcardDraft(null); void performCreateNewTask(title, parentPath);
  };
  const openPanel = (next: Panel) => setPanel(current => current === next ? 'none' : next);
  const startPanelResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const initialWidth = rightPanelWidth;
    const resize = (move: PointerEvent) => setRightPanelWidth(Math.max(320, Math.min(720, initialWidth + startX - move.clientX)));
    const stop = () => { document.body.style.userSelect = ''; window.removeEventListener('pointermove', resize); window.removeEventListener('pointerup', stop); };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', resize);
    window.addEventListener('pointerup', stop, { once: true });
  };
  const updateCurrentMetadata = (metadata: NoteMetadata) => {
    if (!note) return;
    setNote(current => current ? { ...current, metadata } : current);
    setNoteSummaries(current => current.map(summary => summary.id === metadata.id ? { ...summary, title: metadata.title, tags: metadata.tags, subtopics: metadata.subtopics } : summary));
  };
  const openContext = (event: React.MouseEvent, entry: LibraryEntry) => { event.preventDefault(); setContextEntry({ entry, x: event.clientX, y: event.clientY }); };
  const closeContext = () => setContextEntry(null);
  const submitFileAction = async (name?: string) => {
    if (!fileAction) return;
    try {
      if (fileAction.kind === 'rename' && fileAction.entry) {
        const path = fileAction.entry.kind === 'task' ? await renameTask(library.path, fileAction.entry.path, name ?? '') : await renameNote(library.path, fileAction.entry.path, name ?? '');
        if (note?.path === fileAction.entry.path) setNote(current => current ? { ...current, path } : current);
        if (splitNote?.path === fileAction.entry.path) setSplitNote(current => current ? { ...current, path } : current);
        if (task?.path === fileAction.entry.path) setTask(current => current ? { ...current, path, title: name ?? current.title } : current);
        const selected = selectedEntry;
        if (selected?.path === fileAction.entry.path) setSelectedEntry({ ...selected, path, name: name ?? selected.name });
      }
      if (fileAction.kind === 'renameFolder' && fileAction.entry) {
        const sourcePath = fileAction.entry.path;
        const path = await renameFolder(library.path, sourcePath, name ?? '');
        const replacePrefix = (value: string) => value === sourcePath ? path : value.startsWith(`${sourcePath}/`) ? `${path}/${value.slice(sourcePath.length + 1)}` : value;
        setNote(current => current && current.path.startsWith(`${sourcePath}/`) ? { ...current, path: replacePrefix(current.path) } : current);
        setSplitNote(current => current && current.path.startsWith(`${sourcePath}/`) ? { ...current, path: replacePrefix(current.path) } : current);
        setTask(current => current && current.path.startsWith(`${sourcePath}/`) ? { ...current, path: replacePrefix(current.path) } : current);
        setActiveFolder(current => replacePrefix(current));
        setSelectedEntry({ ...fileAction.entry, path, name: path.split('/').pop() ?? fileAction.entry.name });
      }
      if (fileAction.kind === 'delete' && fileAction.entry) {
        if (fileAction.entry.kind === 'folder') {
          await deleteFolder(library.path, fileAction.entry.path);
          if (note?.path.startsWith(`${fileAction.entry.path}/`)) setNote(null);
          if (splitNote?.path.startsWith(`${fileAction.entry.path}/`)) setSplitNote(null);
          if (task?.path.startsWith(`${fileAction.entry.path}/`)) setTask(null);
          if (activeFolder === fileAction.entry.path || activeFolder.startsWith(`${fileAction.entry.path}/`)) setActiveFolder('');
        } else {
          if (fileAction.entry.kind === 'task') await deleteTask(library.path, fileAction.entry.path);
          else await deleteNote(library.path, fileAction.entry.path);
          if (note?.path === fileAction.entry.path) setNote(null);
          if (splitNote?.path === fileAction.entry.path) setSplitNote(null);
          if (task?.path === fileAction.entry.path) setTask(null);
        }
        setSelectedEntry(null);
      }
      if (fileAction.kind === 'folder') setActiveFolder(await createFolder(library.path, fileAction.parentPath ?? '', name ?? ''));
      await refreshTree();
    } catch (reason) { setError(String(reason)); } finally { setFileAction(null); }
  };

  const breadcrumbTaskPath = tasksOpen && selectedEntry?.kind === 'task'
    ? selectedEntry.path
    : null;
  const breadcrumbLocale = navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  const overallProgressLabel = breadcrumbLocale === 'ru' ? 'Общий прогресс задачи' : 'Overall task progress';
  const handleTaskSnapshot = useCallback((next: TaskDocument) => {
    setTask((current) => current?.path === next.path && current.revision !== next.revision ? next : current);
  }, []);
  const taskProgress = task ? getTaskProgress(task.sections) : null;

  return <main className="app-shell">
    <header className="topbar" inert={drawing ? true : undefined}>
      <Button label={libraryOpen ? 'Hide library' : 'Show library'} variant="ghost" size="sm" isIconOnly icon={libraryOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />} onClick={() => setLibraryOpen(value => !value)} />
      <nav className="breadcrumb" aria-label="Current file path"><span>{library.displayName}</span>{selectedEntry?.path && selectedEntry.path.split('/').map((part, index) => <Fragment key={`${part}-${index}`}><span>/</span><strong>{part.replace(/\.md$/, '')}</strong></Fragment>)}{breadcrumbTaskPath === task?.path && taskProgress && taskProgress.total > 0 && <span className="breadcrumb-progress" title={`${overallProgressLabel}: ${taskProgress.done}/${taskProgress.total} (${taskProgress.percent}%)`} aria-label={`${overallProgressLabel}: ${taskProgress.done}/${taskProgress.total} (${taskProgress.percent}%)`}><span>{`${taskProgress.done}/${taskProgress.total} · ${taskProgress.percent}%`}</span><progress value={taskProgress.done} max={taskProgress.total} aria-label={overallProgressLabel} /></span>}{breadcrumbTaskPath === task?.path && task && <TaskRunUsage items={task.sections.flatMap(section => section.items)} locale={breadcrumbLocale} className="breadcrumb-run-totals" />}</nav>
      <div className="topbar-actions"><Button label="Show note panel" variant="ghost" size="sm" isIconOnly icon={<PanelRightOpen size={18} />} isDisabled={!note || tasksOpen} onClick={() => openPanel('details')} /><Button label="Settings" tooltip="Settings" variant="ghost" size="sm" isIconOnly icon={<SettingsIcon size={18} />} onClick={() => openPanel('settings')} /></div>
    </header>
    <section className="workspace">
      {libraryOpen && <aside className="library" aria-label="Library" inert={drawing ? true : undefined}>
        <LibrarySearch libraryPath={library.path} locale={breadcrumbLocale} onOpen={openSearchResult} />
        <div className="library-heading"><span>{library.displayName}</span><span className="library-create" ref={rootCreateAnchor}><Button label="Create in library root" tooltip="Create in library root" variant="ghost" size="sm" isIconOnly icon={<Plus size={17} />} onClick={() => setNewItemPopover(current => current === 'root' ? null : 'root')} />{newItemPopover === 'root' && <NewItemPopover anchor={rootCreateAnchor.current} onNote={() => { setNewItemParent(''); setNewNoteOpen(true); setNewItemPopover(null); }} onTask={() => { setNewItemParent(''); setNewTaskOpen(true); setNewItemPopover(null); }} onFolder={() => { setFileAction({ kind: 'folder', parentPath: '' }); setNewItemPopover(null); }} onClose={() => setNewItemPopover(null)} />}</span></div>
        <section className="file-tree-section"><div className="tree">{tree.length ? <Tree entries={tree} activePath={selectedEntry?.path} activeFolder={activeFolder} onOpen={path => void openNote(path)} onFolder={path => { setActiveFolder(path); setSelectedEntry({ path, name: path.split('/').pop() ?? '', kind: 'folder', children: [] }); }} onContext={openContext} /> : <div className="empty-tree">No files yet</div>}</div><section className="recent-notes"><button className="section-toggle" type="button" onClick={() => setRecentOpen(value => !value)}><ChevronDown className={recentOpen ? '' : 'collapsed'} size={13} />Recent</button>{recentOpen && recentNotes.map(item => <button key={item.path} type="button" onClick={() => void openNote(item.path)}><FileText size={13} />{item.name}</button>)}</section></section>
      </aside>}
      {tasksOpen ? <TaskWorkspace path={library.path} taskPath={task?.path} focusRequest={taskFocusRequest?.documentPath === task?.path ? taskFocusRequest : null} onSnapshot={handleTaskSnapshot} onFocusConsumed={token => setTaskFocusRequest(current => current?.token === token ? null : current)} /> : <section className="document-column"><section className={`document-area ${splitNote ? `split ${splitOrientation}` : ''}`} ref={documentAreaRef} aria-label="Note editor" inert={drawing ? true : undefined}>{note ? <><NotePane document={note} session={editorSession} split={Boolean(splitNote)} orientation={splitOrientation} toolbarVisible={splitNote ? primaryToolbarVisible : true} style={splitNote ? { flex: `0 0 ${splitRatio}%` } : undefined} linkTargets={availableLinkTargets.filter(target => target.id !== note.metadata.id)} summaries={noteSummaries} onChange={content => setNote(current => current ? { ...current, content } : current)} onOpenLink={path => void openInSplit(path)} onDraw={request => void beginDrawing(note.path, request)} resolveDrawingPreview={drawingId => resolveDrawingPreview(note.path, drawingId)} onOrientation={setSplitOrientation} onToggleToolbar={() => setPrimaryToolbarVisible(current => !current)} />{splitNote && <><div className="split-divider" role="separator" aria-label="Resize editors" aria-orientation={splitOrientation === 'vertical' ? 'vertical' : 'horizontal'} onPointerDown={startSplitResize} /><NotePane document={splitNote} session={splitSession} split orientation={splitOrientation} toolbarVisible={splitToolbarVisible} linkTargets={availableLinkTargets.filter(target => target.id !== splitNote.metadata.id)} summaries={noteSummaries} onChange={content => setSplitNote(current => current ? { ...current, content } : current)} onOpenLink={path => void openInSplit(path)} onDraw={request => void beginDrawing(splitNote.path, request)} resolveDrawingPreview={drawingId => resolveDrawingPreview(splitNote.path, drawingId)} onClose={() => { setSplitNote(null); setPrimaryToolbarVisible(true); }} onOrientation={setSplitOrientation} onToggleToolbar={() => setSplitToolbarVisible(current => !current)} /></>}</> : <div className="blank-document"><FileText size={28} /><strong>Open a note or create one</strong></div>}</section>{drawing && <div className="drawing-stage"><Suspense fallback={<div className="drawing-loading">Loading canvas…</div>}><DrawingCanvas initialScene={drawing.scene} onSave={async (scene: string, svg: string) => { await finishDrawing(scene, svg); }} onCancel={cancelDrawing} /></Suspense></div>}{flashcardDraft && <FlashcardEditorDock draft={flashcardDraft} working={flashcardWorking} confirmNavigation={Boolean(pendingFlashcardAction)} onChange={setFlashcardDraft} onSave={() => void saveFlashcardDraft()} onClose={requestCloseFlashcardEditor} onDiscard={discardFlashcardChanges} onKeepEditing={() => { setPendingFlashcardAction(null); setTaskFocusRequest(null); }} />}</section>}
      {!tasksOpen && panel === 'details' && <><div className="right-panel-resizer" onPointerDown={startPanelResize} /><aside className="right-panel details-panel" style={{ width: rightPanelWidth, flexBasis: rightPanelWidth }}><div className="panel-tabs"><button className={detailsTab === 'note' ? 'selected' : ''} onClick={() => setDetailsTab('note')}>Note</button><button className={detailsTab === 'cards' ? 'selected' : ''} onClick={() => setDetailsTab('cards')}>Flashcards</button><button className={detailsTab === 'chat' ? 'selected' : ''} onClick={() => setDetailsTab('chat')}>Chat</button></div>{note && detailsTab === 'note' && <NoteDetails key={note.path} metadata={note.metadata} libraryPath={library.path} tags={libraryTags} summaries={noteSummaries} notePath={note.path} onTags={setLibraryTags} onSave={updateCurrentMetadata} />}{note && detailsTab === 'cards' && <FlashcardsPanel key={note.path} libraryPath={library.path} notePath={note.path} refreshVersion={flashcardRefreshVersion} onEdit={requestFlashcardDraft} onStudy={() => setReviewScope({ kind: 'note', path: note.path, label: note.metadata.title })} onError={setError} />}{note && detailsTab === 'chat' && <NoteChatPanel key={note.path} libraryPath={library.path} document={note} onError={setError} />}</aside></>}
      {panel === 'settings' && <><div className="right-panel-resizer" onPointerDown={startPanelResize} /><aside className="right-panel settings-panel" style={{ width: rightPanelWidth, flexBasis: rightPanelWidth }}><div className="panel-heading"><span>Settings</span><Button label="Close" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={() => setPanel('none')} /></div><div className="panel-tabs"><button className={settingsTab === 'git' ? 'selected' : ''} onClick={() => setSettingsTab('git')}>Git</button><button className={settingsTab === 'mcp' ? 'selected' : ''} onClick={() => setSettingsTab('mcp')}>MCP</button><button className={settingsTab === 'llm' ? 'selected' : ''} onClick={() => setSettingsTab('llm')}>LLM</button></div>{settingsTab === 'git' ? <><div className="git-tabs panel-tabs"><button className={gitTab === 'changes' ? 'selected' : ''} onClick={() => setGitTab('changes')}>Changes</button><button className={gitTab === 'history' ? 'selected' : ''} onClick={() => setGitTab('history')}>History</button></div>{gitTab === 'changes' ? <div className="git-content">{git?.changes.length ? git.changes.map(change => <button className="git-change" key={change.path} onClick={() => void openPath(change.path)}><b>{change.status || 'M'}</b>{change.path}</button>) : <div className="empty-state"><GitBranch size={25} /><strong>No changes to commit</strong></div>}</div> : <div className="history">{git?.commits.length ? git.commits.map(commit => <article className="commit" key={commit.id}><strong>{commit.summary}</strong><span>{commit.authoredAt} · {commit.id}</span></article>) : <div className="empty-state"><GitBranch size={25} /><strong>No commits yet</strong></div>}</div>}</> : settingsTab === 'mcp' ? <McpSettings library={library} config={mcpConfig} /> : <LlmSettingsPanel onError={setError} />}</aside></>}
    </section>
    {newNoteOpen && <NewNoteDialog templates={templates} onCancel={() => setNewNoteOpen(false)} onCreate={(title, template) => void createNewNote(title, template, newItemParent)} />}
    {newTaskOpen && <NewTaskDialog onCancel={() => setNewTaskOpen(false)} onCreate={title => void createNewTask(title, newItemParent)} />}
    {fileAction && <FileActionDialog action={fileAction} onCancel={() => setFileAction(null)} onSubmit={name => void submitFileAction(name)} />}
    {contextEntry && <div className="context-menu" style={{ left: contextEntry.x, top: contextEntry.y }}>{contextEntry.entry.kind === 'note' && <><button onClick={() => { setFileAction({ kind: 'rename', entry: contextEntry.entry }); closeContext(); }}>Rename</button><button onClick={() => { setFileAction({ kind: 'delete', entry: contextEntry.entry }); closeContext(); }}>Delete</button></>}{contextEntry.entry.kind === 'folder' && <><button onClick={() => { setFolderProperties(contextEntry.entry.path); closeContext(); }}>Folder properties</button><button onClick={() => { setReviewScope({ kind: 'folder', path: contextEntry.entry.path, label: contextEntry.entry.name }); closeContext(); }}>Review flashcards</button><button onClick={() => { setActiveFolder(contextEntry.entry.path); setNewNoteOpen(true); closeContext(); }}>New note</button><button onClick={() => { setFileAction({ kind: 'renameFolder', entry: contextEntry.entry }); closeContext(); }}>Rename folder</button><button onClick={() => { setFileAction({ kind: 'delete', entry: contextEntry.entry }); closeContext(); }}>Delete folder</button></>}<button onClick={() => { setFileAction({ kind: 'folder', parentPath: contextEntry.entry.kind === 'folder' ? contextEntry.entry.path : contextEntry.entry.path.split('/').slice(0, -1).join('/') }); closeContext(); }}>New folder</button><button onClick={() => { void revealInFinder(library.path, contextEntry.entry.path).catch(reason => setError(String(reason))); closeContext(); }}>Reveal in Finder</button></div>}
    {contextEntry?.entry.kind === 'task' && <div className="context-menu" style={{ left: contextEntry.x, top: contextEntry.y }}><button onClick={() => { setFileAction({ kind: 'rename', entry: contextEntry.entry }); closeContext(); }}>Rename</button><button onClick={() => { setFileAction({ kind: 'delete', entry: contextEntry.entry }); closeContext(); }}>Delete</button></div>}
    {reviewScope && <ReviewSession libraryPath={library.path} scope={reviewScope} onClose={() => setReviewScope(null)} onError={setError} />}
    {folderProperties && <FolderProperties libraryPath={library.path} folderPath={folderProperties} onClose={() => setFolderProperties(null)} onSaved={() => { void refreshTree(); if (task?.path.startsWith(`${folderProperties}/`) || task?.path === `${folderProperties}.md`) void loadTask(task.path); }} />}
    {error && <div className="workspace-error" role="alert">{error}<button onClick={() => setError(null)} aria-label="Close error"><X size={15} /></button></div>}
  </main>;
}

export default function App() {
  const [activeLibrary, setActiveLibrary] = useState<LibrarySummary | null>(null);
  const [recentLibraries, setRecentLibraries] = useState<RecentLibrary[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { void getStartupState().then(state => { setActiveLibrary(state.activeLibrary); setRecentLibraries(state.recentLibraries); }).finally(() => setLoaded(true)); }, []);
  if (!loaded) return <main className="app-shell" />;
  if (!activeLibrary) return <LibraryChooser recentLibraries={recentLibraries} onOpen={setActiveLibrary} />;
  return <Workspace library={activeLibrary} />;
}
