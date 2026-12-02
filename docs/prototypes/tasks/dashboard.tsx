import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { ChevronDown, FileText, FolderOpen, FolderPlus, ListChecks, Plus, Trash2 } from 'lucide-react';
import { TaskDashboard, type Task, type TaskDashboardAction } from '../../../src/TaskDashboard';
import '../../../src/popover-select.css';
import icon from '../../../src-tauri/icons/icon.png';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@astryxdesign/theme-neutral/theme.css';
import './dashboard.css';

const phases = ['Секция 0 · Базовые механики', 'Секция 1 · Жизнь города'];
const initial: Task[] = [
  { revision: '1', id: 'P0-01', title: 'Реализовать диалоги NPC', phase: phases[0], status: 'done', tags: ['диалоги', 'npc'], dependencies: [], stages: [{ title: 'Спроектировать формат диалогов', done: true }, { title: 'Добавить ветвление', done: true }] },
  { revision: '1', id: 'P0-02', title: 'Реализовать работу NPC', phase: phases[0], status: 'active', tags: ['npc', 'npcwork'], dependencies: [], stages: [{ title: 'Описать расписание', done: true }, { title: 'Добавить переходы', done: false }, { title: 'Проверить в симуляции', done: false }] },
  { revision: '1', id: 'P1-01', title: 'Посещение магазина NPC', phase: phases[1], status: 'done', tags: ['npc', 'магазин'], dependencies: ['P0-01'], stages: [{ title: 'Открыть магазин', done: true }, { title: 'Обработать покупку', done: true }, { title: 'Показать результат', done: true }] },
  { revision: '1', id: 'P1-02', title: 'Причины пропуска работы', phase: phases[1], status: 'discussion', tags: ['npcwork'], dependencies: ['P0-02'], stages: [{ title: 'Собрать причины', done: false }, { title: 'Согласовать правила', done: false }] },
];

function Preview() {
  const [tasks, setTasks] = useState(initial);
  const [allPhases, setPhases] = useState(phases);
  const [tasksOpen, setTasksOpen] = useState(true);
  const [notesOpen, setNotesOpen] = useState(false);
  const [selectedSection, setSelectedSection] = useState<string | null>(null);
  const [taskRequest, setTaskRequest] = useState<TaskDashboardAction | null>(null);
  const [taskActionSerial, setTaskActionSerial] = useState(0);
  const requestTaskAction = (kind: TaskDashboardAction['kind']) => {
    setTaskActionSerial(serial => serial + 1);
    setTaskRequest({ kind, serial: taskActionSerial + 1 });
  };
  return <div className="app">
    <header className="top"><img src={icon} alt="" /><strong>Selarite</strong><span>/</span>Rockcastle</header>
    <div className="workspace">
      <aside><div className="folder"><ChevronDown size={14} /><FolderOpen size={17} /> Rockcastle</div>
        <div className="task-nav-heading"><button className="nav active-nav" onClick={() => setTasksOpen(value => !value)}><ChevronDown size={14} className={tasksOpen ? '' : 'collapsed'} /><ListChecks size={16} />Задачи</button><span className="task-sidebar-actions">
          <button className="task-sidebar-action" aria-label="Новая секция" title="Новая секция" onClick={() => requestTaskAction('section')}><FolderPlus size={15}/></button>
          <button className="task-sidebar-action" aria-label="Новая задача" title="Новая задача" onClick={() => requestTaskAction('task')}><Plus size={16}/></button>
          <button className="task-sidebar-action" aria-label="Удалить секцию" title="Удалить секцию" disabled={!selectedSection} onClick={() => requestTaskAction('deleteSection')}><Trash2 size={15}/></button>
        </span></div>
        {tasksOpen && <div className="nav-children"><button className={selectedSection === null ? 'selected' : ''} onClick={() => setSelectedSection(null)}>Все секции</button>{allPhases.map(phase => <button className={selectedSection === phase ? 'selected' : ''} key={phase} onClick={() => setSelectedSection(phase)}>{phase}</button>)}</div>}
        <button className="nav" onClick={() => setNotesOpen(value => !value)}><ChevronDown size={14} className={notesOpen ? '' : 'collapsed'} /><FileText size={15} />Заметки</button>
        {notesOpen && <div className="nav-children"><button>Все заметки</button><button>AI Research</button><button>Dev</button></div>}
      </aside>
      <TaskDashboard locale="ru" phases={allPhases} tasks={tasks} selectedSection={selectedSection} requestAction={taskRequest} onActionConsumed={() => setTaskRequest(null)} onAddPhase={async name => setPhases(current => [...current, name])} onDeletePhase={async (name, expectedTasks) => {
        const removed = new Set(expectedTasks.map(task => task.id));
        setPhases(current => current.filter(phase => phase !== name));
        setTasks(current => current.filter(task => task.phase !== name).map(task => ({ ...task, dependencies: task.dependencies.filter(id => !removed.has(id)) })));
        setSelectedSection(current => current === name ? null : current);
      }}
        onSave={async (draft, original) => setTasks(current => {
          if (original) return current.map(task => task.id === original.id ? { ...task, ...draft } : task);
          const prefix = 'P' + allPhases.indexOf(draft.phase) + '-';
          const n = current.filter(task => task.id.startsWith(prefix)).length + 1;
          return [...current, { ...draft, id: prefix + String(n).padStart(2, '0'), revision: '1' }];
        })}/>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Theme theme={neutralTheme} mode="light"><Preview /></Theme>);
