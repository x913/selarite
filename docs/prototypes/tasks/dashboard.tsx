import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { ChevronDown, FileText, FolderOpen, ListChecks } from 'lucide-react';
import { TaskDashboard, type Task } from '../../../src/TaskDashboard';
import icon from '../../../src-tauri/icons/icon.png';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@astryxdesign/theme-neutral/theme.css';
import './dashboard.css';

const phases = ['Этап 0 · Базовые механики', 'Этап 1 · Жизнь города'];
const initial: Task[] = [
  { revision: '1', id: 'P0-01', title: 'Реализовать диалоги NPC', phase: phases[0], status: 'done', tags: ['диалоги', 'npc'], dependencies: [] },
  { revision: '1', id: 'P0-02', title: 'Реализовать работу NPC', phase: phases[0], status: 'active', tags: ['npc', 'npcwork'], dependencies: [] },
  { revision: '1', id: 'P1-01', title: 'Посещение магазина NPC', phase: phases[1], status: 'done', tags: ['npc', 'магазин'], dependencies: ['P0-01'] },
  { revision: '1', id: 'P1-02', title: 'Причины пропуска работы', phase: phases[1], status: 'discussion', tags: ['npcwork'], dependencies: ['P0-02'] },
];

function Preview() {
  const [tasks, setTasks] = useState(initial);
  const [allPhases, setPhases] = useState(phases);
  return <div className="app">
    <header className="top"><img src={icon} alt="" /><strong>Selarite</strong><span>/</span>Rockcastle</header>
    <div className="workspace">
      <aside><div className="folder"><ChevronDown size={14} /><FolderOpen size={17} /> Rockcastle</div>
        <div className="nav active-nav"><ListChecks size={16} />Задачи</div>
        <div className="nav"><FileText size={15} />План развития</div>
      </aside>
      <TaskDashboard locale="ru" phases={allPhases} tasks={tasks} onAddPhase={async name => setPhases(current => [...current, name])}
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
