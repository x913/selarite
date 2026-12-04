import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Button } from '@astryxdesign/core/Button';
import DOMPurify from 'dompurify';
import { ArrowUp, Check, ChevronDown, Columns2, FileText, FolderOpen, FolderPlus, Globe2, ListChecks, Pencil, PanelLeftClose, PanelLeftOpen, PanelRightOpen, PanelTopClose, PanelTopOpen, PlugZap, Plus, Rows3, Save, Settings as SettingsIcon, X } from 'lucide-react';
import { marked } from 'marked';
import TaskWorkspace from './TaskWorkspace';
import { getTaskProgress } from './TaskDashboard';
import { TaskRunUsage } from './TaskRunUsage';
import PopoverSelect from './PopoverSelect';
import LibraryChooser from './LibraryChooser';
import { FlashcardEditorDock, FlashcardsPanel, ReviewSession, isFlashcardDraftDirty, type FlashcardDraft, type ReviewScope } from './Flashcards';
import MilkdownEditor, { type DrawingRequest, type MilkdownHandle } from './MilkdownEditor';
import LibrarySearch from './LibrarySearch';
import LibraryGitPanel from './LibraryGitPanel';
import { useLibraryDocumentDrag } from './useLibraryDocumentDrag';
import { chatWithNote, clearNoteChat, countNoteContext, createFlashcard, createFolder, createLibraryTag, createNote, createTask, deleteFolder, deleteNote, deleteTask, getFolderTaskPrefix, getGitOverview, getLibraryLinkTargets, getLibraryTags, getLibraryTemplates, getLibraryTree, getLlmModels, getLlmSettings, getMcpConnectionConfig, getNoteChat, getNoteSummaries, getRecentNotes, getStartupState, getWorkspaceSession, moveLibraryDocument, readNote, readTask, renameFolder, renameNote, renameTask, revealInFinder, saveLlmSettings, saveWorkspaceSession, setFolderTaskPrefix, summarizeNoteChat, testLlmConnection, updateFlashcard, updateTaskMetadata, writeNote, loadNoteDrawing, saveNoteDrawing, getNoteDrawingPreview, openExternalUrl, type ChatMessage, type GitOverview, type LibraryEntry, type LibrarySearchResult, type LibrarySummary, type LinkTarget, type LlmSettings, type McpConnectionConfig, type NoteChat, type NoteDocument, type NoteMetadata, type NoteSummary, type RecentLibrary, type RecentNote, type SourceEntry, type TaskDocument, type WorkspaceSession } from './desktop';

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

const parentFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

type ContextMenuAction = { label: string; onClick?: () => void; submenu?: ContextMenuAction[] };

const escapeMarkdownLabel = (value: string) => value.replace(/[\\\[\]]/g, '\\$&');
const normalizeSourceValue = (value: string) => value.trim().match(/^\[(?:\\.|[^\]\\])*\]\((selarite:\/\/[^)]+)\)$/i)?.[1] ?? value;

function ContextMenu({ x, y, actions, onClose }: { x: number; y: number; actions: ContextMenuAction[]; onClose: () => void }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [activeSubmenu, setActiveSubmenu] = useState<number | null>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const [submenuSide, setSubmenuSide] = useState<'left' | 'right'>('right');
  const [submenuTop, setSubmenuTop] = useState<number | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }, [x, y, actions.length]);

  useLayoutEffect(() => {
    if (activeSubmenu === null || !menuRef.current || !submenuRef.current) return;
    const menuRect = menuRef.current.getBoundingClientRect();
    const submenuRect = submenuRef.current.getBoundingClientRect();
    setSubmenuSide(menuRect.right + submenuRect.width + 8 <= window.innerWidth ? 'right' : 'left');
    const correction = submenuRect.bottom > window.innerHeight - 8 ? window.innerHeight - 8 - submenuRect.bottom : submenuRect.top < 8 ? 8 - submenuRect.top : 0;
    setSubmenuTop(-6 + correction);
  }, [activeSubmenu]);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>(':scope > .context-menu-item-wrap button')?.focus();
  }, []);
  useEffect(() => {
    if (activeSubmenu === null) return;
    submenuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [activeSubmenu]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (activeSubmenu !== null) {
        menuRef.current?.querySelector<HTMLButtonElement>(`button[data-menu-index="${activeSubmenu}"]`)?.focus();
        setActiveSubmenu(null);
      } else onClose();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [activeSubmenu, onClose]);

  const runAction = (action: ContextMenuAction) => { setActiveSubmenu(null); action.onClick?.(); onClose(); };
  return <div
    ref={menuRef}
    className="context-menu"
    role="menu"
    aria-label="Library actions"
    style={{ left: position.left, top: position.top }}
    onKeyDown={event => {
      if (event.key === 'ArrowRight') {
        const index = Number((event.target as HTMLElement).dataset.menuIndex);
        if (actions[index]?.submenu) { event.preventDefault(); setActiveSubmenu(index); }
      }
      if (event.key === 'ArrowLeft' && activeSubmenu !== null) {
        event.preventDefault();
        menuRef.current?.querySelector<HTMLButtonElement>(`button[data-menu-index="${activeSubmenu}"]`)?.focus();
        setActiveSubmenu(null);
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const current = event.target as HTMLElement;
        const scope = current.closest('.context-submenu') ?? menuRef.current;
        const selector = scope?.classList.contains('context-submenu') ? ':scope > button' : ':scope > .context-menu-item-wrap > button';
        const buttons = [...(scope?.querySelectorAll<HTMLButtonElement>(selector) ?? [])];
        const index = buttons.indexOf(current as HTMLButtonElement);
        if (index >= 0 && buttons.length > 1) {
          event.preventDefault();
          buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }
      }
    }}
  >
    {actions.map((action, index) => action.label === '---' ? <div key={`separator-${index}`} className="context-menu-separator" role="separator" /> : <div className="context-menu-item-wrap" key={action.label}>
      <button
        type="button"
        role="menuitem"
        data-menu-index={index}
        aria-haspopup={action.submenu ? 'menu' : undefined}
        aria-expanded={action.submenu ? activeSubmenu === index : undefined}
        onClick={() => action.submenu ? setActiveSubmenu(activeSubmenu === index ? null : index) : runAction(action)}
        onKeyDown={event => { if (event.key === 'ArrowRight' && action.submenu) { event.preventDefault(); setActiveSubmenu(index); } }}
      ><span>{action.label}</span>{action.submenu && <span className="context-menu-chevron" aria-hidden="true">›</span>}</button>
      {action.submenu && activeSubmenu === index && <div ref={submenuRef} className={`context-menu context-submenu ${submenuSide}`} role="menu" style={submenuTop === null ? undefined : { top: submenuTop }} onMouseLeave={() => setActiveSubmenu(null)}>{action.submenu.map(item => <button key={item.label} type="button" role="menuitem" onClick={() => runAction(item)}>{item.label}</button>)}</div>}
    </div>)}
  </div>;
}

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
    <button type="button" role="menuitem" onClick={onNote}><FileText size={15} /><span>Note</span></button>
    <button type="button" role="menuitem" onClick={onTask}><ListChecks size={15} /><span>Task</span></button>
    <button type="button" role="menuitem" onClick={onFolder}><FolderPlus size={15} /><span>Folder</span></button>
  </div>, document.body);
}

type TreeProps = {
  entries: LibraryEntry[];
  activePath?: string;
  activeFolder: string;
  dirtyPaths: Set<string>;
  collapsedFolders: Set<string>;
  dragSource: string | null;
  dropTarget: string | null;
  onToggleFolder: (path: string) => void;
  onOpen: (path: string, kind: LibraryEntry['kind']) => void;
  onFolder: (path: string) => void;
  onContext: (event: React.MouseEvent, entry: LibraryEntry) => void;
  level?: number;
};

function Tree({ entries, level = 0, ...props }: TreeProps) {
  return <>{entries.map(entry => {
    if (entry.kind !== 'folder') {
      return <button
        type="button"
        className={`tree-item ${props.activePath === entry.path ? 'active' : ''} ${entry.kind === 'task' ? 'task-entry' : ''}`}
        key={entry.path}
        data-tree-document={entry.path}
        data-drag-source={props.dragSource === entry.path || undefined}
        style={{ paddingLeft: 12 + level * 16 }}
        onClick={() => props.onOpen(entry.path, entry.kind)}
        onContextMenu={event => props.onContext(event, entry)}
      >{entry.kind === 'task' ? <ListChecks size={15} /> : <FileText size={15} />}<span>{entry.name}</span>{props.dirtyPaths.has(entry.path) && <span className="git-dirty-dot" aria-label="Changed file" />}</button>;
    }
    const collapsed = props.collapsedFolders.has(entry.path);
    return <section className="tree-folder-group" key={entry.path}>
      <div
        className={`tree-folder ${props.activeFolder === entry.path ? 'active' : ''}`}
        data-tree-folder={entry.path}
        data-drop-target={props.dropTarget === entry.path || undefined}
        style={{ paddingLeft: 4 + level * 16 }}
        onContextMenu={event => props.onContext(event, entry)}
      >
        <button className="tree-folder-toggle" aria-label={collapsed ? `Expand ${entry.name}` : `Collapse ${entry.name}`} onClick={() => props.onToggleFolder(entry.path)}><ChevronDown className={collapsed ? 'collapsed' : ''} size={15} /></button>
        <button className="tree-folder-name" onClick={() => props.onFolder(entry.path)}><FolderOpen size={16} /><span>{entry.name}</span></button>
        {props.dirtyPaths.has(entry.path) && <span className="git-dirty-dot" aria-label="Changed files in folder" />}
      </div>
      {!collapsed && <Tree {...props} entries={entry.children} level={level + 1} />}
    </section>;
  })}</>;
}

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

type DetailsMetadata = Pick<NoteMetadata, 'id' | 'tags' | 'subtopics' | 'sources' | 'created' | 'updated'>;

function DocumentDetails({
  metadata, libraryPath, tags, summaries, onTags, onSave, onSourceOpen, onSubtopicOpen,
}: {
  metadata: DetailsMetadata;
  libraryPath: string;
  tags: string[];
  summaries: NoteSummary[];
  onTags: (tags: string[]) => void;
  onSave: (metadata: DetailsMetadata) => void | Promise<boolean>;
  onSourceOpen?: (source: SourceEntry) => void;
  onSubtopicOpen?: (note: NoteSummary) => void;
}) {
  const [tagQuery, setTagQuery] = useState('');
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<number | null>(null);
  const [sourceDraft, setSourceDraft] = useState<SourceEntry>({ title: '', source: '' });
  const [subtopicPickerOpen, setSubtopicPickerOpen] = useState(false);
  const sourceEditorRef = useRef<HTMLDivElement>(null);
  const savingSource = useRef(false);
  const matches = tags.filter(tag => tag.toLowerCase().includes(tagQuery.toLowerCase()) && !metadata.tags.includes(tag));
  const addTag = async (name: string) => {
    const catalog = await createLibraryTag(libraryPath, name);
    onTags(catalog);
    void onSave({ ...metadata, tags: [...metadata.tags, catalog.find(tag => tag.toLowerCase() === name.toLowerCase()) ?? name] });
    setTagQuery('');
  };
  const beginSourceEdit = (index: number) => {
    setEditingSource(index);
    setSourceDraft(metadata.sources[index] ?? { title: '', source: '' });
  };
  const saveSourceEdit = async () => {
    if (editingSource === null || savingSource.current) return;
    const sources = [...metadata.sources];
    sources[editingSource] = { ...sourceDraft, source: onSourceOpen ? normalizeSourceValue(sourceDraft.source.trim()) : sourceDraft.source };
    savingSource.current = true;
    try {
      const result = await onSave({ ...metadata, sources: sources.filter(item => item.title || item.source) });
      if (result !== false) setEditingSource(null);
    } finally {
      savingSource.current = false;
    }
  };
  useEffect(() => {
    if (editingSource === null) return;
    const cancelOnOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !sourceEditorRef.current?.contains(event.target)) setEditingSource(null);
    };
    window.addEventListener('mousedown', cancelOnOutsideClick);
    return () => window.removeEventListener('mousedown', cancelOnOutsideClick);
  }, [editingSource]);
  const sourceKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveSourceEdit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setEditingSource(null);
    }
  };
  const sourceEditor = (index: number) => <div className="source-fields" ref={sourceEditorRef} key={index}>
    <input value={sourceDraft.title} placeholder="Title" autoFocus onKeyDown={sourceKeyDown} onChange={event => setSourceDraft({ ...sourceDraft, title: event.target.value })} />
    <input value={sourceDraft.source} placeholder="Source" onKeyDown={sourceKeyDown} onChange={event => setSourceDraft({ ...sourceDraft, source: event.target.value })} />
  </div>;
  return <><div className="note-details">
    <div className="details-field"><div className="details-section-heading"><span>Tags</span><button className="add-source" type="button" aria-label="Add tag" title="Add tag" onClick={() => setTagInputOpen(true)}><Plus size={16} /></button></div><div className="tag-chips">{metadata.tags.map(tag => <button key={tag} type="button" onClick={() => onSave({ ...metadata, tags: metadata.tags.filter(value => value !== tag) })}>{tag}<X size={12} /></button>)}</div>{tagInputOpen && <><input value={tagQuery} autoFocus onChange={event => setTagQuery(event.target.value)} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') { event.preventDefault(); if (tagQuery.trim()) void addTag(tagQuery); setTagInputOpen(false); } }} placeholder="Add tag" />{tagQuery && <div className="tag-options">{matches.map(tag => <button key={tag} type="button" onClick={() => { void addTag(tag); setTagInputOpen(false); }}>{tag}</button>)}{!tags.some(tag => tag.toLowerCase() === tagQuery.trim().toLowerCase()) && <button type="button" onClick={() => { void addTag(tagQuery); setTagInputOpen(false); }}>+ Create “{tagQuery}”</button>}</div>}</>}</div>
    <div className="details-field">
      <div className="details-section-heading"><span>Subtopics</span><button className="add-source" type="button" aria-label="Add subtopic" title="Add subtopic" onClick={() => setSubtopicPickerOpen(true)}><Plus size={16} /></button></div>
      {metadata.subtopics.map(id => {
        const note = summaries.find(summary => summary.id === id);
        return <div className="subtopic-item" key={id}>
          {note && onSubtopicOpen ? <button className="subtopic-link" type="button" onClick={() => onSubtopicOpen(note)}>{note.title}</button> : <span>{note?.title ?? 'Missing note'}</span>}
          <button type="button" aria-label={`Remove ${note?.title ?? id}`} onClick={() => onSave({ ...metadata, subtopics: metadata.subtopics.filter(value => value !== id) })}><X size={14} /></button>
        </div>;
      })}
    </div>
    <div className="details-field">
      <div className="details-section-heading"><span>Sources</span><button className="add-source" type="button" aria-label="Add source" title="Add source" onClick={() => beginSourceEdit(metadata.sources.length)}><Plus size={16} /></button></div>
      {metadata.sources.map((item, index) => editingSource === index ? sourceEditor(index) : <div className="source-item-row" key={index}>
        <button className="source-item" type="button" onClick={() => onSourceOpen ? onSourceOpen(item) : beginSourceEdit(index)}>{item.title || item.source || 'Untitled source'}</button>
        {onSourceOpen && <>
          <button type="button" className="source-action" aria-label="Edit source" title="Edit source" onClick={() => beginSourceEdit(index)}><Pencil size={14} /></button>
          <button type="button" className="source-action" aria-label="Remove source" title="Remove source" onClick={() => onSave({ ...metadata, sources: metadata.sources.filter((_, position) => position !== index) })}><X size={14} /></button>
        </>}
      </div>)}
      {editingSource === metadata.sources.length && sourceEditor(editingSource)}
    </div>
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

function NotePane({ document, session, editorRef, split, orientation, toolbarVisible, linkTargets: targets, summaries, onChange, onOpenLink, onDraw, resolveDrawingPreview, onClose, onOrientation, onToggleToolbar, style }: { document: NoteDocument; session: number; editorRef: React.Ref<MilkdownHandle>; split: boolean; orientation: 'vertical' | 'horizontal'; toolbarVisible: boolean; linkTargets: LinkTarget[]; summaries: NoteSummary[]; onChange: (content: string) => void; onOpenLink: (target: LinkTarget) => void; onDraw: (request: DrawingRequest) => void; resolveDrawingPreview: (drawingId: string) => Promise<string>; onClose?: () => void; onOrientation?: (orientation: 'vertical' | 'horizontal') => void; onToggleToolbar?: () => void; style?: React.CSSProperties }) {
  return <section className={`note-pane ${toolbarVisible ? '' : 'toolbar-hidden'}`} style={style}>{split && <header className="editor-pane-heading"><strong>{document.metadata.title || document.path.replace(/\.md$/, '')}</strong><span>{onToggleToolbar && <Button label={toolbarVisible ? 'Hide formatting toolbar' : 'Show formatting toolbar'} variant="ghost" size="sm" isIconOnly icon={toolbarVisible ? <PanelTopClose size={15} /> : <PanelTopOpen size={15} />} onClick={onToggleToolbar} />}{onOrientation && <><Button label="Split right" variant="ghost" size="sm" isIconOnly icon={<Columns2 size={15} />} onClick={() => onOrientation('vertical')} /><Button label="Split below" variant="ghost" size="sm" isIconOnly icon={<Rows3 size={15} />} onClick={() => onOrientation('horizontal')} /></>}{onClose && <Button label="Close split" variant="ghost" size="sm" isIconOnly icon={<X size={16} />} onClick={onClose} />}</span></header>}<MilkdownEditor key={session} ref={editorRef} content={document.content} notePath={document.path} resolveDrawingPreview={resolveDrawingPreview} onDraw={onDraw} linkTargets={targets} onChange={onChange} onOpenLink={onOpenLink} /><section className="document-sources"><h2>Sources</h2>{document.metadata.sources.length ? <ul>{document.metadata.sources.map((item, index) => <li key={index}>{item.title || item.source}{item.title && item.source && ` ${item.source}`}</li>)}</ul> : <span>No sources</span>}<h2 className="subtopics-heading">Subtopics</h2>{document.metadata.subtopics.length ? <ul>{document.metadata.subtopics.map(id => { const target = summaries.find(summary => summary.id === id); return <li key={id}>{target ? <button className="document-subtopic" onClick={() => onOpenLink({ ...target, kind: 'note' })}>{target.title}</button> : 'Missing note'}</li>; })}</ul> : <span>No subtopics</span>}</section></section>;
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

const noteSignature = (document: NoteDocument) =>
  JSON.stringify({ content: document.content, metadata: { ...document.metadata, updated: '' } });

function Workspace({ library }: { library: LibrarySummary }) {
  const [task, setTask] = useState<TaskDocument | null>(null);
  const tasksOpen = Boolean(task);
  const navigationRef = useRef(0);
  const splitNavigationRef = useRef(0);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [recentOpen, setRecentOpen] = useState(true);
  const [panel, setPanel] = useState<Panel>('none');
  const [detailsTab, setDetailsTab] = useState<DetailsTab>('note');
  const [settingsTab, setSettingsTab] = useState<'git' | 'mcp' | 'llm'>('git');
  const [tree, setTree] = useState<LibraryEntry[]>([]);
  const [recentNotes, setRecentNotes] = useState<RecentNote[]>([]);
  const [noteSummaries, setNoteSummaries] = useState<NoteSummary[]>([]);
  const [availableLinkTargets, setAvailableLinkTargets] = useState<LinkTarget[]>([]);
  const [activeFolder, setActiveFolder] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<LibraryEntry | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarScrollTopRef = useRef(0);
  const [sessionReady, setSessionReady] = useState(false);
  const sessionSnapshotRef = useRef<WorkspaceSession | null>(null);
  const submittedSessionRef = useRef<string | null>(null);
  const scrollSaveTimer = useRef(0);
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
  const savedNoteSignatures = useRef(new Map<string, string>());
  const pendingNoteSaves = useRef(new Map<string, { signature: string; preserveFilename: boolean; result: Promise<NoteDocument> }>());
  const primaryEditor = useRef<MilkdownHandle>(null);
  const splitEditor = useRef<MilkdownHandle>(null);
  const treeRefreshRequest = useRef(0);
  const taskWrites = useRef(new Set<Promise<TaskDocument>>());
  const movingRef = useRef(false);
  const [moving, setMoving] = useState(false);
  const [revealPath, setRevealPath] = useState<string | null>(null);
  const openNotes = useRef({ note, splitNote });
  useLayoutEffect(() => { openNotes.current = { note, splitNote }; }, [note, splitNote]);
  const gitRefreshRequest = useRef(0);
  const [mcpConfig, setMcpConfig] = useState<McpConnectionConfig | null>(null);
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newItemParent, setNewItemParent] = useState('');
  const [newItemPopover, setNewItemPopover] = useState<string | null>(null);
  const rootCreateAnchor = useRef<HTMLSpanElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [contextEntry, setContextEntry] = useState<{ entry: LibraryEntry; x: number; y: number } | null>(null);
  const [folderProperties, setFolderProperties] = useState<string | null>(null);
  const [taskFocusRequest, setTaskFocusRequest] = useState<TaskFocusRequest | null>(null);
  const [fileAction, setFileAction] = useState<FileAction | null>(null);
  const fileActionWorking = useRef(false);
  const [reviewScope, setReviewScope] = useState<ReviewScope | null>(null);
  const [flashcardDraft, setFlashcardDraft] = useState<FlashcardDraft | null>(null);
  const [pendingFlashcardAction, setPendingFlashcardAction] = useState<PendingFlashcardAction | null>(null);
  const [flashcardWorking, setFlashcardWorking] = useState(false);
  const [flashcardRefreshVersion, setFlashcardRefreshVersion] = useState(0);
  const [drawing, setDrawing] = useState<{ request: DrawingRequest; notePath: string; scene: string | null; previousPanel: Panel } | null>(null);
  const flashcardDirty = flashcardDraft ? isFlashcardDraftDirty(flashcardDraft) : false;
  const resolveDrawingPreview = useCallback((notePath: string, drawingId: string) => getNoteDrawingPreview(library.path, notePath, drawingId), [library.path]);
  const beginDrawing = useCallback(async (notePath: string, request: DrawingRequest) => {
    if (movingRef.current || !note || (note.path !== notePath && splitNote?.path !== notePath)) return;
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
        savedNoteSignatures.current.set(persisted.path, noteSignature(persisted));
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
  const refreshTree = useCallback(async () => {
    const request = ++treeRefreshRequest.current;
    const [nextTree, nextRecent, nextSummaries, nextTargets] = await Promise.all([
      getLibraryTree(library.path),
      getRecentNotes(library.path),
      getNoteSummaries(library.path),
      getLibraryLinkTargets(library.path).catch(reason => {
        if (request === treeRefreshRequest.current) setError(String(reason));
        return null;
      }),
    ]);
    if (request !== treeRefreshRequest.current) return;
    setTree(nextTree);
    setRecentNotes(nextRecent);
    setNoteSummaries(nextSummaries);
    if (nextTargets) setAvailableLinkTargets(nextTargets);
  }, [library.path]);
  const refreshGit = useCallback(async (next?: GitOverview) => {
    const request = ++gitRefreshRequest.current;
    const overview = next ?? await getGitOverview(library.path);
    if (request === gitRefreshRequest.current) setGit(overview);
  }, [library.path]);

  const saveNote = useCallback((document: NoteDocument, preserveFilename = false) => {
    const signature = noteSignature(document);
    const previous = pendingNoteSaves.current.get(document.path);
    if (previous?.signature === signature && previous.preserveFilename === preserveFilename) return previous.result;
    const result = (previous?.result.catch(() => document) ?? Promise.resolve(document)).then(async lastSaved => {
      const path = lastSaved.path;
      if (savedNoteSignatures.current.get(path) === signature) return lastSaved;
      const title = documentTitle(document.content);
      const metadata = title && title !== document.metadata.title ? { ...document.metadata, title } : document.metadata;
      const saved = await writeNote(library.path, path, document.content, metadata, preserveFilename);
      savedNoteSignatures.current.set(saved.path, noteSignature(saved));
      if (saved.path !== path) {
        savedNoteSignatures.current.delete(path);
        const adoptPath = (current: NoteDocument | null) => {
          if (!current || current.path !== path) return current;
          return noteSignature(current) === signature ? saved : { ...current, path: saved.path };
        };
        setNote(adoptPath);
        setSplitNote(adoptPath);
        setSelectedEntry(current => current?.path === path ? { ...current, path: saved.path, name: saved.metadata.title } : current);
        setFlashcardDraft(current => current?.notePath === path ? { ...current, notePath: saved.path } : current);
        if (!movingRef.current) void refreshTree().catch(reason => setError(String(reason)));
      }
      if (!movingRef.current) void refreshGit().catch(reason => setError(String(reason)));
      return saved;
    });
    const pending = { signature, preserveFilename, result };
    pendingNoteSaves.current.set(document.path, pending);
    const forget = () => {
      if (pendingNoteSaves.current.get(document.path) === pending) pendingNoteSaves.current.delete(document.path);
    };
    void result.then(forget, forget);
    return result;
  }, [library.path, refreshGit, refreshTree]);

  const reportAutosaveError = useCallback((reason: unknown) => {
    if (!movingRef.current) setError(String(reason));
  }, []);

  async function saveOpenNotes() {
    if (movingRef.current) throw new Error('Wait for the document move to finish.');
    if (note) await saveNote(note);
    if (splitNote) await saveNote(splitNote);
  }

  useEffect(() => {
    let active = true;
    const readSession = getWorkspaceSession(library.path).catch(reason => {
      if (active) setError(String(reason));
      return null;
    });
    void Promise.all([getLibraryTree(library.path), readSession])
      .then(async ([nextTree, session]) => {
        if (!active) return;
        setTree(nextTree);
        if (!session) return;
        setCollapsedFolders(new Set(session.collapsedFolders));
        sidebarScrollTopRef.current = session.sidebarScrollTop;
        submittedSessionRef.current = JSON.stringify(session);
        const selected = session.selectedPath && findTreeEntry(nextTree, session.selectedPath);
        if (selected) {
          setSelectedEntry(selected);
          setActiveFolder(selected.kind === 'folder' ? selected.path : selected.path.split('/').slice(0, -1).join('/'));
        }
        const primary = session.openPrimary && findTreeEntry(nextTree, session.openPrimary.path);
        if (primary && primary.kind === session.openPrimary?.kind) {
          if (primary.kind === 'task') await loadTask(primary.path, true);
          if (primary.kind === 'note') await loadNote(primary.path, true);
        }
      })
      .catch(reason => { if (active) setError(String(reason)); })
      .finally(() => { if (active) setSessionReady(true); });
    return () => { active = false; };
  }, [library.path]);
  useEffect(() => {
    void Promise.all([refreshTree(), refreshGit(), getLibraryTemplates(library.path), getLibraryTags(library.path)])
      .then(([_tree, _git, nextTemplates, nextTags]) => { setTemplates(nextTemplates); setLibraryTags(nextTags); })
      .catch(reason => setError(String(reason)));
  }, [library.path, refreshGit, refreshTree]);
  const persistSession = useCallback(() => {
    window.clearTimeout(scrollSaveTimer.current);
    if (!sessionSnapshotRef.current) return;
    const session = { ...sessionSnapshotRef.current, sidebarScrollTop: sidebarScrollTopRef.current };
    const serialized = JSON.stringify(session);
    if (serialized === submittedSessionRef.current) return;
    submittedSessionRef.current = serialized;
    void saveWorkspaceSession(library.path, session).catch(reason => {
      if (submittedSessionRef.current === serialized) submittedSessionRef.current = null;
      setError(String(reason));
    });
  }, [library.path]);
  const selectedPath = selectedEntry?.path ?? null;
  const taskPath = task?.path;
  const notePath = note?.path;
  useLayoutEffect(() => {
    if (!sessionReady) return;
    sessionSnapshotRef.current = {
      collapsedFolders: [...collapsedFolders],
      selectedPath,
      openPrimary: taskPath ? { kind: 'task', path: taskPath } : notePath ? { kind: 'note', path: notePath } : null,
      sidebarScrollTop: sidebarScrollTopRef.current,
    };
    persistSession();
  }, [collapsedFolders, notePath, persistSession, selectedPath, sessionReady, taskPath]);
  useLayoutEffect(() => {
    if (sessionReady && sidebarRef.current) sidebarRef.current.scrollTop = sidebarScrollTopRef.current;
  }, [libraryOpen, sessionReady]);
  useEffect(() => {
    const persistWhenHidden = () => { if (document.hidden) persistSession(); };
    document.addEventListener('visibilitychange', persistWhenHidden);
    window.addEventListener('pagehide', persistSession);
    return () => {
      document.removeEventListener('visibilitychange', persistWhenHidden);
      window.removeEventListener('pagehide', persistSession);
      persistSession();
    };
  }, [persistSession]);
  const handleSidebarScroll = () => {
    const sidebar = sidebarRef.current;
    if (!sidebar) return;
    sidebarScrollTopRef.current = sidebar.scrollTop;
    window.clearTimeout(scrollSaveTimer.current);
    scrollSaveTimer.current = window.setTimeout(persistSession, 250);
  };
  useEffect(() => {
    const syncExternal = () => {
      if (!document.hidden && !movingRef.current) {
        void Promise.all([refreshTree(), refreshGit()]).catch(reason => setError(String(reason)));
      }
    };
    window.addEventListener('focus', syncExternal);
    document.addEventListener('visibilitychange', syncExternal);
    const timer = window.setInterval(syncExternal, 4000);
    return () => {
      window.removeEventListener('focus', syncExternal);
      document.removeEventListener('visibilitychange', syncExternal);
      window.clearInterval(timer);
    };
  }, [refreshTree, refreshGit]);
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
    if (!note || moving) return;
    if (savedNoteSignatures.current.get(note.path) === noteSignature(note)) return;
    const timer = window.setTimeout(() => {
      if (!movingRef.current) void saveNote(note).catch(reportAutosaveError);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [moving, note, reportAutosaveError, saveNote]);
  useEffect(() => {
    if (!splitNote || moving) return;
    if (savedNoteSignatures.current.get(splitNote.path) === noteSignature(splitNote)) return;
    const timer = window.setTimeout(() => {
      if (!movingRef.current) void saveNote(splitNote).catch(reportAutosaveError);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [moving, reportAutosaveError, splitNote, saveNote]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's' || !note || task) return;
      event.preventDefault();
      if (movingRef.current) return;
      void saveNote(note).catch(reportAutosaveError);
      if (splitNote) void saveNote(splitNote).catch(reportAutosaveError);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [note, reportAutosaveError, saveNote, splitNote, task]);

  const loadNote = async (path: string, restoring = false) => {
    if (movingRef.current) return;
    const request = ++navigationRef.current;
    if (drawing) { setPanel(drawing.previousPanel); setDrawing(null); }
    if (!restoring) {
      setSelectedEntry({ path, name: path.split('/').pop()?.replace(/\.md$/, '') ?? 'Untitled', kind: 'note', children: [] });
      setActiveFolder(path.split('/').slice(0, -1).join('/'));
    }
    setTask(null);
    if (note?.path === path) return;
    try {
      const loaded = await readNote(library.path, path);
      if (request !== navigationRef.current) return;
      setNote(loaded);
      savedNoteSignatures.current.set(loaded.path, noteSignature(loaded));
      setEditorSession(current => current + 1);
    } catch (reason) { if (request === navigationRef.current && !restoring) setError(String(reason)); }
  };
  const loadTask = async (path: string, restoring = false) => {
    if (movingRef.current) return;
    const request = ++navigationRef.current;
    if (drawing) { setPanel(drawing.previousPanel); setDrawing(null); }
    if (!restoring) {
      setSelectedEntry({ path, name: path.split('/').pop()?.replace(/\.md$/, '') ?? 'Untitled', kind: 'task', children: [] });
      setActiveFolder(path.split('/').slice(0, -1).join('/'));
    }
    try { const loaded = await readTask(library.path, path); if (request !== navigationRef.current) return; setTask(loaded); if (!restoring) setSelectedEntry(current => current?.path === path ? { ...current, name: loaded.title } : current); } catch (reason) { if (request === navigationRef.current && !restoring) setError(String(reason)); }
  };
  const openNote = async (path: string, kind?: LibraryEntry['kind']) => {
    if (movingRef.current) return;
    if (kind === 'task') { await openTask(path); return; }
    if (note?.path === path && !task) { await loadNote(path); return; }
    if (flashcardDirty) {
      setPendingFlashcardAction({ kind: 'note', path });
      return;
    }
    setFlashcardDraft(null);
    setPendingFlashcardAction(null);
    await loadNote(path);
  };
  const openTask = async (path: string, preserveFocus = false, focusRequest?: TaskFocusRequest) => {
    if (movingRef.current) return;
    if (!preserveFocus) setTaskFocusRequest(null);
    if (focusRequest) setTaskFocusRequest(focusRequest);
    if (task?.path === path) {
      setSelectedEntry({ path, name: task.title, kind: 'task', children: [] });
      setActiveFolder(parentFolder(path));
      return;
    }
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
  const openInSplit = async (path: string) => {
    if (movingRef.current || path === note?.path || path === splitNote?.path) return;
    const request = ++splitNavigationRef.current;
    try {
      const loaded = await readNote(library.path, path);
      if (request !== splitNavigationRef.current) return;
      savedNoteSignatures.current.set(loaded.path, noteSignature(loaded));
      setSplitNote(loaded);
      setPrimaryToolbarVisible(false);
      setSplitToolbarVisible(false);
      setSplitSession(current => current + 1);
    } catch (reason) {
      if (request === splitNavigationRef.current) setError(String(reason));
    }
  };
  const openDocumentLink = (target: LinkTarget) => {
    if (target.kind === 'task') void openTask(target.path);
    else void openInSplit(target.path);
  };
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
  const performFileAction = async (action: () => Promise<void>) => {
    if (fileActionWorking.current || movingRef.current) return;
    fileActionWorking.current = true;
    try { await action(); }
    catch (reason) { setError(String(reason)); }
    finally { fileActionWorking.current = false; }
  };
  const performCreateNewNote = (title: string, template: string, parentPath = activeFolder) => performFileAction(async () => {
    const created = await createNote(library.path, parentPath, title, template);
    savedNoteSignatures.current.set(created.path, noteSignature(created));
    setTask(null);
    setNote(created);
    setSelectedEntry({ path: created.path, name: created.metadata.title, kind: 'note', children: [] });
    setActiveFolder(parentPath);
    setEditorSession(current => current + 1);
    setNewNoteOpen(false);
    await refreshTree();
    if (panel === 'settings' && settingsTab === 'git') await refreshGit();
  });
  const performCreateNewTask = (title: string, parentPath = activeFolder) => performFileAction(async () => {
    const created = await createTask(library.path, parentPath, title);
    setNewTaskOpen(false);
    await refreshTree();
    await loadTask(created.path);
  });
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
  const updateCurrentTaskMetadata = async (currentTask: TaskDocument, { tags, sources, subtopics }: DetailsMetadata) => {
    try {
      const saved = await writeTask(() => updateTaskMetadata(library.path, currentTask.path, { tags, sources, subtopics }, currentTask.revision));
      setTask(current => current?.id === saved.id && current.revision === currentTask.revision ? saved : current);
      return true;
    } catch (reason) {
      setError(String(reason));
      return false;
    }
  };
  const openTaskSource = async (entry: SourceEntry) => {
    const address = normalizeSourceValue(entry.source.trim());
    const reference = address.match(/^selarite:\/\/(note|task)\/([0-9a-f-]{36})(?:#item=([0-9a-f-]{36}))?$/i);
    try {
      if (!reference) {
        await openExternalUrl(address);
        return;
      }
      const [, kind, id, itemUuid] = reference;
      const target = availableLinkTargets.find(candidate => candidate.kind === kind.toLowerCase() && candidate.id.toLowerCase() === id.toLowerCase());
      if (!target) throw new Error('This linked document is missing from the library.');
      if (target.kind === 'note') {
        await openNote(target.path);
      } else if (itemUuid) {
        const linked = await readTask(library.path, target.path);
        for (const section of linked.sections) {
          const item = section.items.find(candidate => candidate.uuid.toLowerCase() === itemUuid.toLowerCase());
          if (item) {
            await openTask(target.path, true, { documentPath: target.path, sectionId: section.id, itemId: item.id, token: Date.now() + Math.random() });
            return;
          }
        }
        throw new Error('This linked task item is missing from the document.');
      } else {
        await openTask(target.path);
      }
    } catch (reason) {
      setError(String(reason));
    }
  };
  const openContext = (event: React.MouseEvent, entry: LibraryEntry) => { event.preventDefault(); setContextEntry({ entry, x: event.clientX, y: event.clientY }); };
  const closeContext = () => setContextEntry(null);
  const contextActions = (entry: LibraryEntry): ContextMenuAction[] => {
    const reveal = () => { void revealInFinder(library.path, entry.path).catch(reason => setError(String(reason))); };
    const rename = () => setFileAction({ kind: entry.kind === 'folder' ? 'renameFolder' : 'rename', entry });
    const remove = () => setFileAction({ kind: 'delete', entry });
    const copyText = (value: string, notice: string) => {
      void navigator.clipboard.writeText(value)
        .then(() => { setError(null); setNotice(notice); })
        .catch(reason => setError(String(reason)));
    };
    const copyPath = () => copyText(entry.path, 'Copied Path');
    const copyWithUuid = (format: 'mcp' | 'markdown') => {
      const id = entry.id || availableLinkTargets.find(target => target.kind === entry.kind && target.path === entry.path)?.id;
      if (!id) {
        setError('This document has no stable MCP UUID yet. Open it once and try again.');
        return;
      }
      const tool = entry.kind === 'note' ? 'read_note' : 'read_task';
      const field = entry.kind === 'note' ? 'note_path' : 'task_path';
      const url = `selarite://${entry.kind}/${id}`;
      if (format === 'mcp') {
        copyText(`Use Selarite MCP ${tool} with {"${field}":"${url}"}`, 'Copied MCP Reference');
      } else {
        copyText(`[${escapeMarkdownLabel(entry.name)}](${url})`, 'Copied Markdown Link');
      }
    };
    if (entry.kind === 'folder') {
      const create = (kind: 'note' | 'task' | 'folder') => {
        setNewItemParent(entry.path);
        if (kind === 'note') setNewNoteOpen(true);
        if (kind === 'task') setNewTaskOpen(true);
        if (kind === 'folder') setFileAction({ kind: 'folder', parentPath: entry.path });
      };
      return [
        { label: 'New', submenu: [{ label: 'Note', onClick: () => create('note') }, { label: 'Task', onClick: () => create('task') }, { label: 'Folder', onClick: () => create('folder') }] },
        { label: 'Manage', submenu: [{ label: 'Rename', onClick: rename }, { label: 'Delete', onClick: remove }] },
        { label: '---', onClick: () => undefined },
        { label: 'Review flashcards', onClick: () => setReviewScope({ kind: 'folder', path: entry.path, label: entry.name }) },
        { label: 'Reveal in Finder', onClick: reveal },
        { label: 'Folder Properties', onClick: () => setFolderProperties(entry.path) },
      ];
    }
    return [
      { label: 'Manage', submenu: [{ label: 'Rename', onClick: rename }, { label: 'Delete', onClick: remove }] },
      { label: 'Copy', submenu: [
        { label: 'Path', onClick: copyPath },
        { label: 'MCP Reference', onClick: () => copyWithUuid('mcp') },
        { label: 'Markdown Link', onClick: () => copyWithUuid('markdown') },
      ] },
      { label: 'Reveal in Finder', onClick: reveal },
    ];
  };
  const submitFileAction = (name?: string) => performFileAction(async () => {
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
        setCollapsedFolders(current => new Set([...current].map(replacePrefix)));
        setSelectedEntry({ ...fileAction.entry, path, name: path.split('/').pop() ?? fileAction.entry.name });
      }
      if (fileAction.kind === 'delete' && fileAction.entry) {
        if (fileAction.entry.kind === 'folder') {
          const removedFolder = fileAction.entry.path;
          await deleteFolder(library.path, removedFolder);
          setCollapsedFolders(current => new Set([...current].filter(path => path !== removedFolder && !path.startsWith(`${removedFolder}/`))));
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
    } finally { setFileAction(null); }
  });

  const writeTask = useCallback((write: () => Promise<TaskDocument>) => {
    if (movingRef.current) return Promise.reject(new Error('Wait for the document move to finish.'));
    const pending = write();
    taskWrites.current.add(pending);
    const forget = () => taskWrites.current.delete(pending);
    void pending.then(forget, forget);
    return pending;
  }, []);

  const moveDocument = async (sourcePath: string, destinationFolder: string) => {
    if (movingRef.current || fileActionWorking.current || !sessionReady || drawing || flashcardWorking || fileAction || newNoteOpen || newTaskOpen) return;
    const entry = findTreeEntry(tree, sourcePath);
    if (!entry || entry.kind === 'folder' || parentFolder(sourcePath) === destinationFolder) return;
    movingRef.current = true;
    ++navigationRef.current;
    ++splitNavigationRef.current;
    flushSync(() => setMoving(true));
    setError(null);
    try {
      const snapshot = (document: NoteDocument | null, editor: MilkdownHandle | null) => {
        const content = editor?.getEditedMarkdown();
        return document && content !== undefined ? { ...document, content } : document;
      };
      const primary = snapshot(openNotes.current.note, primaryEditor.current);
      const split = snapshot(openNotes.current.splitNote, splitEditor.current);
      // Keep edits visible if saving or moving fails before the editors reload.
      setNote(primary);
      setSplitNote(split);
      const otherSaves = [...pendingNoteSaves.current]
        .filter(([path]) => path !== primary?.path && path !== split?.path)
        .map(([, pending]) => pending.result);
      const [savedPrimary, savedSplit] = await Promise.all([
        primary ? saveNote(primary, true) : null,
        split ? saveNote(split, true) : null,
        Promise.all(otherSaves),
        Promise.all(taskWrites.current),
      ]).catch(reason => { throw new Error(`Could not save pending changes before moving. ${String(reason)}`); });
      const savedSource = primary?.path === sourcePath ? savedPrimary : split?.path === sourcePath ? savedSplit : null;
      const diskSource = savedSource?.path ?? sourcePath;
      const moved = await moveLibraryDocument(library.path, diskSource, destinationFolder);
      const relocate = (path: string) => path === diskSource || path === sourcePath ? moved.path : path;
      const changed = new Set(moved.changedDocuments);
      setAvailableLinkTargets(current => current.map(target => ({ ...target, path: relocate(target.path) })));
      const reloadNote = (document: NoteDocument | null) => {
        if (!document) return null;
        const path = relocate(document.path);
        return path !== document.path || changed.has(path) ? readNote(library.path, path) : document;
      };
      const taskDestination = task ? relocate(task.path) : null;
      const [primaryResult, splitResult, taskResult, treeResult, gitResult] = await Promise.allSettled([
        reloadNote(savedPrimary),
        reloadNote(savedSplit),
        task && taskDestination && (taskDestination !== task.path || changed.has(taskDestination)) ? readTask(library.path, taskDestination) : undefined,
        refreshTree(),
        refreshGit(),
      ]);
      const failures = [primaryResult, splitResult, taskResult, treeResult, gitResult].flatMap(result =>
        result.status === 'rejected' ? [String(result.reason)] : []);

      const adoptNote = (
        loaded: PromiseSettledResult<NoteDocument | null>,
        previous: NoteDocument | null,
        setDocument: React.Dispatch<React.SetStateAction<NoteDocument | null>>,
        setSession: React.Dispatch<React.SetStateAction<number>>,
      ) => {
        if (loaded.status === 'rejected') { setDocument(null); return; }
        const document = loaded.value;
        if (!document) return;
        savedNoteSignatures.current.set(document.path, noteSignature(document));
        setDocument(document);
        if (document.content !== previous?.content) setSession(current => current + 1);
      };
      savedNoteSignatures.current.delete(diskSource);
      adoptNote(primaryResult, primary, setNote, setEditorSession);
      adoptNote(splitResult, split, setSplitNote, setSplitSession);
      if (taskResult.status === 'fulfilled' && taskResult.value) setTask(taskResult.value);
      if (taskResult.status === 'rejected') setTask(null);
      setSelectedEntry({ ...entry, path: moved.path, name: moved.path.split('/').pop()?.replace(/\.md$/i, '') ?? entry.name });
      setActiveFolder(destinationFolder);
      setFlashcardDraft(current => current ? { ...current, notePath: relocate(current.notePath) } : current);
      setPendingFlashcardAction(current => {
        if (current?.kind === 'draft') return { ...current, draft: { ...current.draft, notePath: relocate(current.draft.notePath) } };
        if (current?.kind === 'note') return { ...current, path: relocate(current.path) };
        if (current?.kind === 'task') {
          const focusRequest = current.focusRequest;
          return {
            ...current, path: relocate(current.path),
            focusRequest: focusRequest && { ...focusRequest, documentPath: relocate(focusRequest.documentPath) },
          };
        }
        return current;
      });
      setTaskFocusRequest(current => current ? { ...current, documentPath: relocate(current.documentPath) } : current);
      setCollapsedFolders(current => {
        const next = new Set(current);
        for (let path = destinationFolder; path; path = parentFolder(path)) next.delete(path);
        return next;
      });
      setRevealPath(moved.path);
      if (failures.length) setError(`Moved the document, but could not refresh the workspace. ${failures.join(' ')}`);
    } catch (reason) {
      setError(String(reason));
      void Promise.all([refreshTree(), refreshGit()]).catch(() => {});
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
  };
  const { dragSource, dropTarget, startDrag } = useLibraryDocumentDrag(
    (source, folder) => void moveDocument(source, folder),
    folder => setCollapsedFolders(current => {
      if (!current.has(folder)) return current;
      const next = new Set(current);
      next.delete(folder);
      return next;
    }),
  );
  useLayoutEffect(() => {
    if (!revealPath || moving) return;
    const row = sidebarRef.current?.querySelector(`[data-tree-document="${CSS.escape(revealPath)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setRevealPath(null);
  }, [collapsedFolders, moving, revealPath, tree]);

  const breadcrumbTaskPath = tasksOpen && selectedEntry?.kind === 'task'
    ? selectedEntry.path
    : null;
  const breadcrumbLocale = navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  const overallProgressLabel = breadcrumbLocale === 'ru' ? 'Общий прогресс задачи' : 'Overall task progress';
  const handleTaskSnapshot = useCallback((next: TaskDocument) => {
    setTask((current) => current?.path === next.path && current.revision !== next.revision ? next : current);
  }, []);
  const taskProgress = task ? getTaskProgress(task.sections) : null;
  const gitStatus = !git ? 'unknown' : git.changes.length > 0 ? 'changed' : 'clean';
  const gitSettingsLabel = {
    unknown: 'Open Git settings (status unavailable)',
    changed: 'Open Git settings (uncommitted changes)',
    clean: 'Open Git settings (no uncommitted changes)',
  }[gitStatus];
  const positionRootCreateTooltip = () => {
    if (CSS.supports('(anchor-name: --button) and (position-area: top)')) return;
    const anchor = rootCreateAnchor.current;
    if (!anchor) return;
    const { left, width, top } = anchor.getBoundingClientRect();
    anchor.style.setProperty('--create-tooltip-x', `${left + width / 2}px`);
    anchor.style.setProperty('--create-tooltip-y', `${top - 4}px`);
  };
  const dirtyPaths = new Set<string>();
  for (const change of git?.changes ?? []) {
    for (const path of [change.path, change.oldPath]) {
      if (!path) continue;
      dirtyPaths.add(path);
      for (let boundary = path.lastIndexOf('/'); boundary > 0; boundary = path.lastIndexOf('/', boundary - 1)) {
        dirtyPaths.add(path.slice(0, boundary));
      }
    }
  }

  return <main className="app-shell">
    <header className="topbar" inert={moving || Boolean(drawing) || undefined}>
      <Button label={libraryOpen ? 'Hide library' : 'Show library'} variant="ghost" size="sm" isIconOnly icon={libraryOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />} onClick={() => setLibraryOpen(value => !value)} />
      <nav className="breadcrumb" aria-label="Current file path">
        <span className="breadcrumb-library-name">{library.displayName}</span>
        <button
          type="button"
          className="library-git-status"
          data-status={gitStatus}
          aria-label={gitSettingsLabel}
          title={gitSettingsLabel}
          onClick={() => { setSettingsTab('git'); setPanel('settings'); }}
        />
        {selectedEntry?.path && selectedEntry.path.split('/').map((part, index) => <Fragment key={`${part}-${index}`}><span>/</span><strong>{part.replace(/\.md$/, '')}</strong></Fragment>)}{breadcrumbTaskPath === task?.path && taskProgress && taskProgress.total > 0 && <span className="breadcrumb-progress" title={`${overallProgressLabel}: ${taskProgress.done}/${taskProgress.total} (${taskProgress.percent}%)`} aria-label={`${overallProgressLabel}: ${taskProgress.done}/${taskProgress.total} (${taskProgress.percent}%)`}><span>{`${taskProgress.done}/${taskProgress.total} · ${taskProgress.percent}%`}</span><progress value={taskProgress.done} max={taskProgress.total} aria-label={overallProgressLabel} /></span>}{breadcrumbTaskPath === task?.path && task && <TaskRunUsage items={task.sections.flatMap(section => section.items)} locale={breadcrumbLocale} className="breadcrumb-run-totals" />}
      </nav>
      <div className="topbar-actions"><Button label={tasksOpen ? 'Show task panel' : 'Show note panel'} variant="ghost" size="sm" isIconOnly icon={<PanelRightOpen size={18} />} isDisabled={!note && !task} onClick={() => openPanel('details')} /><Button label="Settings" tooltip="Settings" variant="ghost" size="sm" isIconOnly icon={<SettingsIcon size={18} />} onClick={() => openPanel('settings')} /></div>
    </header>
    <section className="workspace">
      {libraryOpen && <aside
        ref={sidebarRef}
        className="library"
        aria-label="Library"
        aria-busy={moving || undefined}
        inert={moving || Boolean(drawing) || undefined}
        data-tree-dragging={dragSource !== null || undefined}
        onPointerDown={event => { if (sessionReady && !movingRef.current && !fileActionWorking.current && !flashcardWorking) startDrag(event); }}
        onScroll={() => { positionRootCreateTooltip(); handleSidebarScroll(); }}
      >
        <div className="library-toolbar">
          <LibrarySearch libraryPath={library.path} locale={breadcrumbLocale} onOpen={openSearchResult} />
          <span className="library-create" ref={rootCreateAnchor}>
            <Button
              label="Create in library root"
              tooltip="Create in library root"
              variant="ghost"
              size="sm"
              isIconOnly
              icon={<Plus size={17} />}
              onMouseEnter={positionRootCreateTooltip}
              onFocus={positionRootCreateTooltip}
              onClick={() => setNewItemPopover(current => current === 'root' ? null : 'root')}
            />
            {newItemPopover === 'root' && <NewItemPopover
              anchor={rootCreateAnchor.current}
              onNote={() => { setNewItemParent(''); setNewNoteOpen(true); setNewItemPopover(null); }}
              onTask={() => { setNewItemParent(''); setNewTaskOpen(true); setNewItemPopover(null); }}
              onFolder={() => { setFileAction({ kind: 'folder', parentPath: '' }); setNewItemPopover(null); }}
              onClose={() => setNewItemPopover(null)}
            />}
          </span>
          {dragSource !== null && <div
            className="tree-root-drop"
            data-tree-folder=""
            data-drop-target={dropTarget === '' || undefined}
            data-drop-disabled={!parentFolder(dragSource) || undefined}
          ><FolderOpen size={15} />Library root</div>}
        </div>
        <section className="file-tree-section">
          <div className="tree">{tree.length ? <Tree
            entries={tree}
            dirtyPaths={dirtyPaths}
            collapsedFolders={collapsedFolders}
            dragSource={dragSource}
            dropTarget={dropTarget}
            activePath={selectedEntry?.path}
            activeFolder={activeFolder}
            onToggleFolder={path => setCollapsedFolders(current => {
              const next = new Set(current);
              if (next.has(path)) next.delete(path);
              else next.add(path);
              return next;
            })}
            onOpen={openEntry}
            onFolder={path => { navigationRef.current += 1; setActiveFolder(path); setSelectedEntry({ path, name: path.split('/').pop() ?? '', kind: 'folder', children: [] }); }}
            onContext={openContext}
          /> : <div className="empty-tree">No files yet</div>}</div>
          <section className="recent-notes"><button className="section-toggle" type="button" onClick={() => setRecentOpen(value => !value)}><ChevronDown className={recentOpen ? '' : 'collapsed'} size={13} />Recent</button>{recentOpen && recentNotes.map(item => <button key={item.path} type="button" onClick={() => void openNote(item.path)}><FileText size={13} />{item.name}</button>)}</section>
        </section>
      </aside>}
      {task ? <TaskWorkspace path={library.path} document={task} moving={moving} onWrite={writeTask} focusRequest={taskFocusRequest?.documentPath === task?.path ? taskFocusRequest : null} onSnapshot={handleTaskSnapshot} onFocusConsumed={token => setTaskFocusRequest(current => current?.token === token ? null : current)} /> : <section className="document-column" inert={moving || undefined}><section className={`document-area ${splitNote ? `split ${splitOrientation}` : ''}`} ref={documentAreaRef} aria-label="Note editor" inert={drawing ? true : undefined}>{note ? <><NotePane document={note} session={editorSession} editorRef={primaryEditor} split={Boolean(splitNote)} orientation={splitOrientation} toolbarVisible={splitNote ? primaryToolbarVisible : true} style={splitNote ? { flex: `0 0 ${splitRatio}%` } : undefined} linkTargets={availableLinkTargets.filter(target => target.kind !== 'note' || target.path !== note.path)} summaries={noteSummaries} onChange={content => { if (!movingRef.current) setNote(current => current ? { ...current, content } : current); }} onOpenLink={openDocumentLink} onDraw={request => void beginDrawing(note.path, request)} resolveDrawingPreview={drawingId => resolveDrawingPreview(note.path, drawingId)} onOrientation={setSplitOrientation} onToggleToolbar={() => setPrimaryToolbarVisible(current => !current)} />{splitNote && <><div className="split-divider" role="separator" aria-label="Resize editors" aria-orientation={splitOrientation === 'vertical' ? 'vertical' : 'horizontal'} onPointerDown={startSplitResize} /><NotePane document={splitNote} session={splitSession} editorRef={splitEditor} split orientation={splitOrientation} toolbarVisible={splitToolbarVisible} linkTargets={availableLinkTargets.filter(target => target.kind !== 'note' || target.path !== splitNote.path)} summaries={noteSummaries} onChange={content => { if (!movingRef.current) setSplitNote(current => current ? { ...current, content } : current); }} onOpenLink={openDocumentLink} onDraw={request => void beginDrawing(splitNote.path, request)} resolveDrawingPreview={drawingId => resolveDrawingPreview(splitNote.path, drawingId)} onClose={() => { ++splitNavigationRef.current; setSplitNote(null); setPrimaryToolbarVisible(true); }} onOrientation={setSplitOrientation} onToggleToolbar={() => setSplitToolbarVisible(current => !current)} /></>}</> : <div className="blank-document"><FileText size={28} /><strong>Open a note or create one</strong></div>}</section>{drawing && <div className="drawing-stage"><Suspense fallback={<div className="drawing-loading">Loading canvas…</div>}><DrawingCanvas initialScene={drawing.scene} onSave={async (scene: string, svg: string) => { await finishDrawing(scene, svg); }} onCancel={cancelDrawing} /></Suspense></div>}{flashcardDraft && <FlashcardEditorDock draft={flashcardDraft} working={flashcardWorking} confirmNavigation={Boolean(pendingFlashcardAction)} onChange={setFlashcardDraft} onSave={() => void saveFlashcardDraft()} onClose={requestCloseFlashcardEditor} onDiscard={discardFlashcardChanges} onKeepEditing={() => { setPendingFlashcardAction(null); setTaskFocusRequest(null); }} />}</section>}
      {panel === 'details' && (task || note) && <><div className="right-panel-resizer" onPointerDown={startPanelResize} /><aside className="right-panel details-panel" inert={moving || undefined} style={{ width: rightPanelWidth, flexBasis: rightPanelWidth }}>{task ? <DocumentDetails key={task.id} metadata={task} libraryPath={library.path} tags={libraryTags} summaries={noteSummaries} onTags={setLibraryTags} onSave={metadata => updateCurrentTaskMetadata(task, metadata)} onSourceOpen={entry => void openTaskSource(entry)} onSubtopicOpen={entry => void openNote(entry.path)} /> : <><div className="panel-tabs"><button className={detailsTab === 'note' ? 'selected' : ''} onClick={() => setDetailsTab('note')}>Note</button><button className={detailsTab === 'cards' ? 'selected' : ''} onClick={() => setDetailsTab('cards')}>Flashcards</button><button className={detailsTab === 'chat' ? 'selected' : ''} onClick={() => setDetailsTab('chat')}>Chat</button></div>{note && detailsTab === 'note' && <DocumentDetails key={note.path} metadata={note.metadata} libraryPath={library.path} tags={libraryTags} summaries={noteSummaries} onTags={setLibraryTags} onSave={metadata => updateCurrentMetadata({ ...note.metadata, ...metadata })} />}{note && detailsTab === 'cards' && <FlashcardsPanel key={note.path} libraryPath={library.path} notePath={note.path} refreshVersion={flashcardRefreshVersion} onEdit={requestFlashcardDraft} onStudy={() => setReviewScope({ kind: 'note', path: note.path, label: note.metadata.title })} onError={setError} />}{note && detailsTab === 'chat' && <NoteChatPanel key={note.path} libraryPath={library.path} document={note} onError={setError} />}</>}</aside></>}
      {panel === 'settings' && <><div className="right-panel-resizer" onPointerDown={startPanelResize} /><aside className={`right-panel settings-panel ${settingsTab === 'git' ? 'git-settings-panel' : ''}`} inert={moving || undefined} style={{ width: rightPanelWidth, flexBasis: rightPanelWidth }}><div className="panel-heading"><span>Settings</span><Button label="Close" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={() => setPanel('none')} /></div><div className="panel-tabs"><button className={settingsTab === 'git' ? 'selected' : ''} onClick={() => setSettingsTab('git')}>Git</button><button className={settingsTab === 'mcp' ? 'selected' : ''} onClick={() => setSettingsTab('mcp')}>MCP</button><button className={settingsTab === 'llm' ? 'selected' : ''} onClick={() => setSettingsTab('llm')}>LLM</button></div>{settingsTab === 'git' ? <LibraryGitPanel libraryPath={library.path} git={git} onRefresh={refreshGit} onError={reason => setError(String(reason))} beforeCommit={saveOpenNotes} /> : settingsTab === 'mcp' ? <McpSettings library={library} config={mcpConfig} /> : <LlmSettingsPanel onError={setError} />}</aside></>}
    </section>
    {newNoteOpen && <NewNoteDialog templates={templates} onCancel={() => setNewNoteOpen(false)} onCreate={(title, template) => void createNewNote(title, template, newItemParent)} />}
    {newTaskOpen && <NewTaskDialog onCancel={() => setNewTaskOpen(false)} onCreate={title => void createNewTask(title, newItemParent)} />}
    {fileAction && <FileActionDialog action={fileAction} onCancel={() => setFileAction(null)} onSubmit={name => void submitFileAction(name)} />}
    {contextEntry && <ContextMenu x={contextEntry.x} y={contextEntry.y} actions={contextActions(contextEntry.entry)} onClose={closeContext} />}
    {reviewScope && <ReviewSession libraryPath={library.path} scope={reviewScope} onClose={() => setReviewScope(null)} onError={setError} />}
    {folderProperties && <FolderProperties libraryPath={library.path} folderPath={folderProperties} onClose={() => setFolderProperties(null)} onSaved={() => { void refreshTree(); if (task?.path.startsWith(`${folderProperties}/`) || task?.path === `${folderProperties}.md`) void loadTask(task.path); }} />}
    {error && <div className="workspace-error" role="alert">{error}<button onClick={() => setError(null)} aria-label="Close error"><X size={15} /></button></div>}
    {notice && <div className="workspace-notice" role="status">{notice}<button onClick={() => setNotice(null)} aria-label="Close notification"><X size={15} /></button></div>}
  </main>;
}

export default function App() {
  const [activeLibrary, setActiveLibrary] = useState<LibrarySummary | null>(null);
  const [recentLibraries, setRecentLibraries] = useState<RecentLibrary[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { void getStartupState().then(state => { setActiveLibrary(state.activeLibrary); setRecentLibraries(state.recentLibraries); }).finally(() => setLoaded(true)); }, []);
  if (!loaded) return <main className="app-shell" />;
  if (!activeLibrary) return <LibraryChooser recentLibraries={recentLibraries} onOpen={setActiveLibrary} />;
  return <Workspace key={activeLibrary.path} library={activeLibrary} />;
}
