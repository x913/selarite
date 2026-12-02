import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { proportional, Table, useTableGroupedRows, type TableColumn } from '@astryxdesign/core/Table';
import { ArrowDownWideNarrow, Check, Filter, LogOut, Plus, Search, Trash2, X } from 'lucide-react';
import PopoverSelect from './PopoverSelect';
import './task-dashboard.css';

const statusOrder = ['discussion', 'planned', 'active', 'done'] as const;
export type TaskStatus = typeof statusOrder[number];
export type TaskDraft = {
  title: string;
  phase: string;
  status: TaskStatus;
  tags: string[];
  dependencies: string[];
};
export type Task = TaskDraft & { id: string; revision: string };

const copy = {
  en: {
    search: 'Title, tag, status, ID…', filter: 'Filter by status', all: 'All statuses', unfinished: 'Except completed',
    sort: 'Sort within section', byId: 'By ID', byTitle: 'By title', byStatus: 'By status',
    task: 'Task', title: 'Title', status: 'Status', tags: 'Tags', tag: 'Tag', phase: 'Section',
    dependencies: 'Depends on', findDependency: 'Title or ID', cycle: 'Would create a circular dependency',
    statuses: { discussion: 'In discussion', planned: 'Planned', active: 'In progress', done: 'Done' },
    addTask: 'New task', editTask: 'Edit task', addPhase: 'New section', noTasks: 'No tasks yet',
    noResults: 'No matching tasks', progress: 'Completed tasks in the plan', deletePhase: 'Delete section',
    tagAdded: 'Tag already added', addTag: 'Add tag', removeTag: 'Remove tag', save: 'Save', close: 'Close',
    leave: 'Close without saving', confirm: 'Save changes?', duplicatePhase: 'Section already exists', deleteConfirm: 'Delete section?', deleteWarning: 'Move its tasks to another section first.',
  },
  ru: {
    search: 'Название, тег, статус, ID…', filter: 'Фильтр статуса', all: 'Все статусы', unfinished: 'Кроме готовых',
    sort: 'Сортировка внутри секции', byId: 'По ID', byTitle: 'По названию', byStatus: 'По статусу',
    task: 'Задача', title: 'Название', status: 'Статус', tags: 'Теги', tag: 'Тег', phase: 'Секция',
    dependencies: 'Зависит от', findDependency: 'Название или ID', cycle: 'Создаст круговую зависимость',
    statuses: { discussion: 'На обсуждении', planned: 'Запланировано', active: 'В работе', done: 'Готово' },
    addTask: 'Новая задача', editTask: 'Редактирование задачи', addPhase: 'Новая секция', noTasks: 'Пока нет задач',
    noResults: 'Задач не найдено', progress: 'Готовые задачи из принятых в план', deletePhase: 'Удалить секцию',
    tagAdded: 'Этот тег уже добавлен', addTag: 'Добавить тег', removeTag: 'Удалить тег', save: 'Сохранить', close: 'Закрыть',
    leave: 'Закрыть без сохранения', confirm: 'Сохранить изменения?', duplicatePhase: 'Такая секция уже есть', deleteConfirm: 'Удалить секцию?', deleteWarning: 'Сначала перенесите задачи в другую секцию.',
  },
};
type Labels = typeof copy.en;
type Props = {
  tasks: Task[];
  phases: string[];
  locale?: keyof typeof copy;
  selectedSection?: string | null;
  onSave: (draft: TaskDraft, original: Task | null) => Promise<void>;
  onAddPhase: (name: string) => Promise<void>;
  onDeletePhase?: (name: string) => Promise<void>;
};

const fold = (value: string) => value.trim().normalize('NFC').toLowerCase();

function Modal({ title, dismiss, children, actions, error, busy, closeLabel }: {
  title: string; dismiss: () => void; children?: ReactNode; actions: ReactNode; error: string; busy: boolean; closeLabel: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="task-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
    <header><h2>{title}</h2><Button label={closeLabel} tooltip={closeLabel} variant="ghost" size="sm" isIconOnly
      icon={<X size={16}/>} onClick={dismiss} isDisabled={busy}/></header>
    {children}
    {error && <p role="alert" className="task-error">{error}</p>}
    <footer>{actions}</footer>
  </dialog>;
}

function TagChips({ tags, catalog, labels, onChange }: {
  tags: string[]; catalog: string[]; labels: Labels; onChange: (tags: string[]) => void;
}) {
  const [entry, setEntry] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const editing = entry !== null;
  const name = (entry ?? '').trim().replace(/^#+/, '').trim();
  const needle = fold(name);
  const selected = new Set(tags.map(fold));
  const matches = catalog.filter(tag => fold(tag).includes(needle));

  useEffect(() => {
    if (!editing) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !area.current?.contains(event.target) && !add.current?.contains(event.target)) {
        setEntry(null);
      }
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [editing]);

  function finish() {
    setEntry(null);
    add.current?.focus();
  }

  return <fieldset><legend className="task-tag-heading"><span>{labels.tags}</span>
    <button ref={add} className="task-add-tag" type="button" title={labels.addTag} aria-label={labels.addTag}
      aria-expanded={editing} onClick={() => { setEntry(''); input.current?.focus(); }}><Plus size={16}/></button>
  </legend>
    {tags.length > 0 && <div className="task-chips">{tags.map(tag => <span key={tag}>#{tag}
      <button type="button" title={labels.removeTag + ' ' + tag} aria-label={labels.removeTag + ' ' + tag}
        onClick={() => onChange(tags.filter(value => value !== tag))}><X size={13}/></button>
    </span>)}</div>}
    {editing && <div className="task-tag-input" ref={area}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setEntry(null); }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        finish();
      }}>
      <input ref={input} autoFocus value={entry} aria-label={labels.tag} placeholder={labels.tag}
        onChange={event => setEntry(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!needle || selected.has(needle)) return;
          const existing = catalog.find(tag => fold(tag) === needle);
          onChange([...tags, existing ?? name]);
          finish();
        }}/>
      {selected.has(needle) && <small role="status">{labels.tagAdded}</small>}
      {matches.length > 0 && <div className="task-tag-matches">{matches.map(tag =>
        <button type="button" key={tag} disabled={selected.has(fold(tag))} onClick={() => {
          setEntry(tag);
          input.current?.focus();
        }}>#{tag}{selected.has(fold(tag)) && <Check size={12}/>}</button>)}</div>}
    </div>}
  </fieldset>;
}

function blockedDependencies(tasks: Task[], original: Task | null) {
  const blocked = new Set<string>();
  if (!original) return blocked;
  const successors = new Map<string, string[]>();
  for (const task of tasks) {
    for (const id of task.dependencies) {
      if (!successors.has(id)) successors.set(id, []);
      successors.get(id)!.push(task.id);
    }
  }
  const pending = [original.id];
  while (pending.length) {
    const id = pending.pop()!;
    if (blocked.has(id)) continue;
    blocked.add(id);
    for (const successor of successors.get(id) ?? []) pending.push(successor);
  }
  return blocked;
}

function statusOptions(labels: Labels) {
  return statusOrder.map(key => ({ value: key, label: labels.statuses[key] }));
}

function TaskEditor({ original, initial, tasks, phases, catalog, labels, onSave, onAddPhase, close }: {
  original: Task | null; initial: TaskDraft; tasks: Task[]; phases: string[]; catalog: string[]; labels: Labels;
  onSave: Props['onSave']; onAddPhase: Props['onAddPhase']; close: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [confirm, setConfirm] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newSection, setNewSection] = useState('');
  const valid = Boolean(draft.title.trim() && (draft.phase || newSection.trim()));
  const blocked = blockedDependencies(tasks, original);
  const choices = tasks.filter(item => item.id !== original?.id && fold(item.id + ' ' + item.title).includes(fold(query)));
  const title = confirm ? labels.confirm : original ? labels.editTask + ' · ' + original.id : labels.addTask;

  function dismiss() {
    if (confirm) setConfirm(false);
    else if (JSON.stringify({ ...draft, phase: draft.phase || newSection.trim() }) !== JSON.stringify(initial)) setConfirm(true);
    else close();
  }
  async function save() {
    const phase = draft.phase || newSection.trim();
    if (!draft.title.trim() || !phase || busy) return;
    setBusy(true);
    setError('');
    try {
      const nextDraft = { ...draft, title: draft.title.trim(), phase };
      if (!draft.phase) {
        await onAddPhase(phase);
        setDraft(nextDraft);
      }
      await onSave(nextDraft, original);
      close();
    } catch (reason) {
      setError(String(reason));
      setBusy(false);
      setConfirm(false);
    }
  }
  return <Modal title={title} dismiss={dismiss} busy={busy} error={error} closeLabel={labels.close} actions={<>
    {confirm && <Button label={labels.leave} tooltip={labels.leave} isIconOnly size="sm" variant="secondary"
      icon={<LogOut size={16}/>} onClick={close} isDisabled={busy}/>}
    <Button label={labels.save} tooltip={labels.save} isIconOnly size="sm" variant="primary" icon={<Check size={17}/>}
      onClick={() => void save()} isDisabled={!valid || busy}/>
  </>}>
    {!confirm && <fieldset className="task-editor-body" disabled={busy}>
      <div className="task-fields">
        <label>{labels.title}<input autoFocus value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })}/></label>
        <label>{labels.status}<PopoverSelect ariaLabel={labels.status} value={draft.status} options={statusOptions(labels)}
          onChange={value => setDraft({ ...draft, status: value as TaskStatus })}/></label>
        <label>{labels.phase}{phases.length ? <PopoverSelect ariaLabel={labels.phase} value={draft.phase} options={phases.map(phase => ({ value: phase, label: phase }))}
          placeholder={labels.phase} onChange={phase => setDraft({ ...draft, phase })}/> : <input aria-label={labels.phase} placeholder={labels.phase} value={newSection} onChange={event => setNewSection(event.target.value)}/>}</label>
      </div>
      <TagChips labels={labels} tags={draft.tags} catalog={catalog} onChange={tags => setDraft({ ...draft, tags })}/>
      <fieldset><legend>{labels.dependencies}</legend>
        <input type="search" placeholder={labels.findDependency} aria-label={labels.findDependency} value={query} onChange={event => setQuery(event.target.value)}/>
        <div className="task-dep-options">{choices.map(other => {
          const checked = draft.dependencies.includes(other.id);
          const disabled = !checked && blocked.has(other.id);
          return <label key={other.id} title={disabled ? labels.cycle : undefined}>
            <input type="checkbox" checked={checked} disabled={disabled} onChange={() => {
              const dependencies = checked ? draft.dependencies.filter(id => id !== other.id) : [...draft.dependencies, other.id];
              setDraft({ ...draft, dependencies });
            }}/><code>{other.id}</code>{other.title}
          </label>;
        })}</div>
      </fieldset>
    </fieldset>}
  </Modal>;
}

function NewPhase({ phases, labels, onAddPhase, close }: {
  phases: string[]; labels: Labels; onAddPhase: Props['onAddPhase']; close: () => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const duplicate = phases.some(phase => fold(phase) === fold(name));
  const valid = Boolean(name.trim()) && !duplicate;
  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      await onAddPhase(name.trim());
      close();
    } catch (reason) {
      setBusy(false);
      setError(String(reason));
    }
  }
  return <Modal title={labels.addPhase} dismiss={close} busy={busy} error={error} closeLabel={labels.close}
    actions={<Button label={labels.save} tooltip={labels.save} isIconOnly size="sm" variant="primary"
      icon={<Check size={17}/>} isDisabled={!valid || busy} onClick={() => void save()}/>}>
    <div className="task-editor-body"><label>{labels.title}
      <input autoFocus value={name} disabled={busy} onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void save(); }}/>
    </label>{duplicate && <small role="status">{labels.duplicatePhase}</small>}</div>
  </Modal>;
}

function AddMenu({ labels, onTask, onSection }: { labels: Labels; onTask: () => void; onSection: () => void }) {
  return <PopoverSelect value="" ariaLabel={labels.addTask} actionMenu trigger={<Plus size={17}/>} options={[
    { value: 'section', label: labels.addPhase }, { value: 'task', label: labels.addTask },
  ]} onChange={value => value === 'section' ? onSection() : onTask()}/>;
}

function SectionActions({ labels, onDelete, canDelete }: { labels: Labels; onDelete?: () => void; canDelete: boolean }) {
  if (!onDelete) return null;
  return <span className="task-section-actions" onClick={event => event.stopPropagation()}>
    <PopoverSelect value="" ariaLabel={labels.deletePhase} actionMenu trigger={<Trash2 size={16}/>} options={[{
      value: 'delete', label: canDelete ? labels.deletePhase : labels.deleteWarning,
    }]} onChange={() => { if (canDelete) onDelete(); }}/>
  </span>;
}

function DeleteSection({ name, count, labels, onConfirm, close }: { name: string; count: number; labels: Labels; onConfirm: () => Promise<void>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={labels.deleteConfirm + ' · ' + name} dismiss={close} busy={busy} error={error} closeLabel={labels.close}
    actions={<Button label={labels.deletePhase} tooltip={labels.deletePhase} isIconOnly variant="primary" icon={<Trash2 size={17}/>} isDisabled={busy}
      onClick={() => { setBusy(true); void onConfirm().then(close).catch(reason => { setError(String(reason)); setBusy(false); }); }}/>}>
    <div className="task-editor-body"><p>{count ? labels.deleteWarning : labels.noTasks}</p></div>
  </Modal>;
}

type Editor = { original: Task | null; initial: TaskDraft };
type DashboardRow = Task | { phase: string; empty: true };

export function TaskDashboard({ tasks, phases, locale = 'en', selectedSection = null, onSave, onAddPhase, onDeletePhase }: Props) {
  const labels = copy[locale];
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('id');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [newPhase, setNewPhase] = useState<'phase' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleteSection, setDeleteSection] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const allPhases = [...new Set([...phases, ...tasks.map(task => task.phase)])];
  const displayedPhases = selectedSection ? allPhases.filter(section => section === selectedSection) : allPhases;
  const knownTags = new Map<string, string>();
  for (const tag of tasks.flatMap(task => task.tags)) {
    if (!knownTags.has(fold(tag))) knownTags.set(fold(tag), tag);
  }
  const catalog = [...knownTags.values()].sort((a, b) => a.localeCompare(b, locale));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || editor || newPhase || deleteSection) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('dialog, [role="dialog"], .new-note-backdrop') || document.querySelector('dialog[open], [role="dialog"], .new-note-backdrop') || target?.isContentEditable) return;
      if (target?.matches('input, textarea, select') && !target.closest('.task-search')) return;
      if (event.code === 'KeyS' || event.key.toLowerCase() === 's') {
        event.preventDefault();
        setNewPhase('phase');
      } else if (event.code === 'KeyT' || event.key.toLowerCase() === 't') {
        event.preventDefault();
        if (allPhases.length) create(selectedSection && allPhases.includes(selectedSection) ? selectedSection : allPhases[0]);
        else create('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [allPhases, deleteSection, editor, newPhase, selectedSection]);

  function create(phase: string) {
    setEditor({ original: null, initial: { title: '', phase, status: 'planned', tags: [], dependencies: [] } });
  }
  function edit(task: Task) {
    setEditor({ original: task, initial: { title: task.title, phase: task.phase, status: task.status, tags: task.tags, dependencies: task.dependencies } });
  }
  function openRow(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('dialog, .popover-select, .task-section-actions, .task-link')) return;
    if (target.closest('button, a, input, textarea, select')) return;
    const row = target.closest('tr');
    const taskId = row?.querySelector<HTMLElement>('[data-task-id]')?.dataset.taskId;
    if (!taskId) return;
    const task = tasks.find(item => item.id === taskId);
    if (task) edit(task);
  }
  async function changeStatus(task: Task, status: TaskStatus) {
    setSaving(true);
    setError('');
    try {
      await onSave({ title: task.title, phase: task.phase, tags: task.tags, dependencies: task.dependencies, status }, task);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const visible = tasks.filter(task => {
    if (selectedSection && task.phase !== selectedSection) return false;
    if (filter === 'unfinished' ? task.status === 'done' : filter !== 'all' && filter !== task.status) return false;
    const searchable = fold([task.id, task.title, labels.statuses[task.status], task.phase,
      ...task.tags.map(tag => '#' + tag), ...task.dependencies].join(' '));
    return terms.every(term => searchable.includes(term));
  }).sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title, locale);
    if (sort === 'status' && a.status !== b.status) return statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status);
    return a.id.localeCompare(b.id, locale, { numeric: true });
  });

  const rows: DashboardRow[] = [...visible];
  const totals = new Map<string, { planned: number; done: number }>();
  for (const task of tasks) {
    const count = totals.get(task.phase) ?? { planned: 0, done: 0 };
    if (task.status !== 'discussion') count.planned++;
    if (task.status === 'done') count.done++;
    totals.set(task.phase, count);
  }
  if (!terms.length && filter === 'all') {
    for (const phase of displayedPhases) if (!totals.has(phase)) rows.push({ phase, empty: true });
  }
  const grouped = useTableGroupedRows<DashboardRow>({
    data: rows, groupOrder: displayedPhases, groupBy: row => row.phase,
    getRowKey: row => 'empty' in row ? 'empty:' + row.phase : row.id,
    collapsedGroups: collapsed,
    onToggleGroup: phase => setCollapsed(current => {
      const next = new Set(current);
      if (next.has(phase)) next.delete(phase); else next.add(phase);
      return next;
    }),
    renderGroupHeader: phase => {
      const { planned, done } = totals.get(phase) ?? { planned: 0, done: 0 };
      return <span className="task-phase"><strong>{phase}</strong><span className="task-phase-side">
        {planned > 0 && <span className="task-progress" title={labels.progress}><progress aria-label={labels.progress} value={done} max={planned}/>{`${done} / ${planned}`}</span>}
        <SectionActions labels={labels} canDelete={!tasks.some(task => task.phase === phase)} onDelete={onDeletePhase ? () => setDeleteSection(phase) : undefined}/>
      </span></span>;
    },
  });
  const columns: TableColumn<DashboardRow>[] = [
    { key: 'title', header: labels.task, width: proportional(4), renderCell: row => 'empty' in row
      ? <span className="task-muted">{labels.noTasks}</span>
      : <button className="task-name" data-task-id={row.id} onClick={() => edit(row)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); edit(row); } }}><code>{row.id}</code><b>{row.title}</b></button> },
    { key: 'status', header: labels.status, width: proportional(2), renderCell: row => 'empty' in row ? null :
      <label className={'task-status ' + row.status}><i/><PopoverSelect ariaLabel={labels.status + ' ' + row.id} value={row.status} options={statusOptions(labels)} disabled={saving}
        onChange={value => void changeStatus(row, value as TaskStatus)}/></label> },
    { key: 'tags', header: labels.tags, width: proportional(2), renderCell: row => 'tags' in row &&
      <div className="task-chips">{row.tags.map(tag => <span key={tag}>#{tag}</span>)}</div> },
    { key: 'dependencies', header: labels.dependencies, width: proportional(1.5), renderCell: row => {
      if (!('dependencies' in row)) return null;
      if (!row.dependencies.length) return <span className="task-muted">—</span>;
      return row.dependencies.map(id => {
        const other = tasks.find(task => task.id === id);
        return other ? <button key={id} className="task-link" onClick={() => edit(other)} title={other.title}>{id}</button> : <code key={id}>{id}</code>;
      });
    } },
  ];
  return <section className="task-dashboard">
    <div className="task-toolbar">
      <label className="task-search"><Search size={15}/><input type="search" placeholder={labels.search} aria-label={labels.search}
        value={query} onChange={event => setQuery(event.target.value)}/></label>
      <label><Filter size={15}/><PopoverSelect ariaLabel={labels.filter} value={filter} options={[{ value: 'all', label: labels.all }, { value: 'unfinished', label: labels.unfinished }, ...statusOptions(labels)]} onChange={setFilter}/></label>
      <label><ArrowDownWideNarrow size={15}/><PopoverSelect ariaLabel={labels.sort} value={sort} options={[{ value: 'id', label: labels.byId }, { value: 'title', label: labels.byTitle }, { value: 'status', label: labels.byStatus }]} onChange={setSort}/></label>
      <AddMenu labels={labels} onSection={() => setNewPhase('phase')} onTask={() => allPhases.length ? create(selectedSection && allPhases.includes(selectedSection) ? selectedSection : allPhases[0]) : create('')}/>
    </div>
    {error && <p className="task-error" role="alert">{error}</p>}
    <div className="task-grid" ref={grid} onClick={openRow}><Table<DashboardRow> data={grouped.data} idKey={grouped.idKey} columns={columns}
      plugins={{ grouped: grouped.plugin }} density="balanced" dividers="rows" hasHover/>
      {!rows.length && <p>{terms.length || filter !== 'all' ? labels.noResults : labels.noTasks}</p>}
    </div>
    {editor && <TaskEditor {...editor} tasks={tasks} phases={allPhases} catalog={catalog} labels={labels} onSave={onSave} onAddPhase={onAddPhase} close={() => setEditor(null)}/>}
    {newPhase && <NewPhase phases={allPhases} labels={labels} onAddPhase={onAddPhase} close={() => setNewPhase(null)}/>}
    {deleteSection && onDeletePhase && <DeleteSection name={deleteSection} count={tasks.filter(task => task.phase === deleteSection).length} labels={labels}
      onConfirm={() => onDeletePhase(deleteSection)} close={() => setDeleteSection(null)}/>}
  </section>;
}
