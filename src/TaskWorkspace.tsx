import { useCallback, useEffect, useRef, useState } from 'react';
import { TaskDashboard, type Task, type TaskDraft } from './TaskDashboard';
import { addTaskPhase, deleteTaskPhase, getTaskBoard, saveTask, type TaskBoard } from './desktop';

const taskLocale = navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
export const tasksLabel = taskLocale === 'ru' ? 'Задачи' : 'Tasks';
export type TaskActionRequest = { kind: 'section' | 'task' | 'deleteSection'; serial: number };

export default function TaskWorkspace({ path, selectedSection, onSectionsChange, requestAction, onActionConsumed }: {
  path: string;
  selectedSection?: string | null;
  onSectionsChange?: (sections: string[]) => void;
  requestAction?: TaskActionRequest | null;
  onActionConsumed?: (serial: number) => void;
}) {
  const [board, setBoard] = useState<TaskBoard | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++request.current;
    try {
      const next = await getTaskBoard(path);
      if (version !== request.current) return;
      setBoard(next);
      setError('');
    } catch (reason) {
      if (version === request.current) setError(String(reason));
    }
  }, [path]);

  useEffect(() => {
    let timer = 0;
    let active = true;
    const schedule = async () => {
      if (!document.hidden) await refresh();
      if (active) timer = window.setTimeout(schedule, 4000);
    };
    // MCP runs in a separate process. Read again after each completed poll.
    void schedule();
    const refreshVisible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('focus', refreshVisible);
    return () => {
      active = false;
      request.current++;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('focus', refreshVisible);
    };
  }, [refresh]);

  useEffect(() => { if (board) onSectionsChange?.(board.phases); }, [board, onSectionsChange]);

  const onSave = async (draft: TaskDraft, original: Task | null) => {
    await saveTask(path, draft, original);
    await refresh();
  };
  const onAddPhase = async (name: string) => {
    await addTaskPhase(path, name);
    await refresh();
  };
  const onDeletePhase = async (name: string, expectedTasks: Array<{ id: string; revision: string }>) => {
    await deleteTaskPhase(path, name, expectedTasks);
    await refresh();
  };

  return <section className="task-workspace" aria-label={tasksLabel}>
    {error && <p role="alert">{error}</p>}
    {board && <TaskDashboard tasks={board.tasks} phases={board.phases} locale={taskLocale}
      selectedSection={selectedSection} onSave={onSave} onAddPhase={onAddPhase} onDeletePhase={onDeletePhase}
      requestAction={requestAction} onActionConsumed={onActionConsumed} />}
  </section>;
}
