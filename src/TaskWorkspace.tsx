import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  type TaskDocument,
  TaskDocumentDashboard,
  type TaskItem,
  type TaskSection,
} from "./TaskDashboard";

const taskLocale = navigator.language.toLowerCase().startsWith("ru")
  ? "ru"
  : "en";
export const tasksLabel = taskLocale === "ru" ? "Задачи" : "Tasks";

type Props = {
  path: string;
  taskPath?: string | null;
  onSnapshot?: (document: TaskDocument) => void;
  focusRequest?: { documentPath: string; sectionId?: string; itemId?: string; token: number } | null;
  onFocusConsumed?: (token: number) => void;
};

const currentKey = (path: string, taskPath?: string | null) =>
  `${path}\u0000${taskPath ?? ""}`;

export default function TaskWorkspace(
  {
    path,
    taskPath,
    onSnapshot,
    focusRequest,
    onFocusConsumed,
  }: Props,
) {
  const target = taskPath ?? null;
  const key = currentKey(path, target);
  const keyRef = useRef(key);
  const requestRef = useRef(0);
  const [taskDocument, setTaskDocument] = useState<TaskDocument | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    keyRef.current = key;
    requestRef.current++;
    setTaskDocument(null);
    setError("");
  }, [key]);
  useEffect(() => {
    if (taskDocument) onSnapshot?.(taskDocument);
  }, [key, onSnapshot, taskDocument]);
  const refresh = useCallback(async () => {
    if (!target) return;
    const version = ++requestRef.current;
    const startedKey = key;
    try {
      const next = await invoke<TaskDocument>("get_task_document", {
        path,
        documentPath: target,
      });
      if (version !== requestRef.current || keyRef.current !== startedKey) {
        return;
      }
      setTaskDocument(next);
      setError("");
    } catch (reason) {
      if (version === requestRef.current && keyRef.current === startedKey) {
        setError(String(reason));
      }
    }
  }, [key, path, target]);
  useEffect(() => {
    if (!target) return;
    let active = true;
    let timer = 0;
    const poll = async () => {
      if (!document.hidden) await refresh();
      if (active) timer = window.setTimeout(poll, 4000);
    };
    void poll();
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      requestRef.current++;
      window.clearTimeout(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, target]);
  const mutate = useCallback(
    async (command: string, payload: Record<string, unknown>) => {
      const startedKey = key;
      const version = requestRef.current;
      const next = await invoke<TaskDocument>(command, payload);
      if (keyRef.current === startedKey && requestRef.current === version) {
        setTaskDocument(next);
      }
      return next;
    },
    [key],
  );
  const addSection = useCallback((title: string, expectedRevision: string) => {
    if (!target) {
      return Promise.reject(new Error("Open a task document first."));
    }
    return mutate("add_task_section", {
      path,
      documentPath: target,
      title,
      expectedRevision,
    }).then(() => undefined);
  }, [mutate, path, target]);
  const saveItem = useCallback(
    (
      sectionId: string,
      item: TaskItem,
      original: TaskItem | null,
      expectedRevision: string,
    ) => {
      if (!target) {
        return Promise.reject(new Error("Open a task document first."));
      }
      return mutate("save_task_item", {
        path,
        documentPath: target,
        sectionId,
        item,
        expectedRevision,
      }).then(() => undefined);
    },
    [mutate, path, target],
  );
  const deleteSection = useCallback(
    (section: TaskSection, expectedRevision: string) => {
      if (!target) {
        return Promise.reject(new Error("Open a task document first."));
      }
      return mutate("delete_task_section", {
        path,
        documentPath: target,
        sectionId: section.id,
        expectedRevision,
      }).then(() => undefined);
    },
    [mutate, path, target],
  );
  const deleteItem = useCallback(
    (section: TaskSection, item: TaskItem, expectedRevision: string) => {
      if (!target) {
        return Promise.reject(new Error("Open a task document first."));
      }
      return mutate("delete_task_item", {
        path,
        documentPath: target,
        sectionId: section.id,
        itemId: item.id,
        expectedRevision,
      }).then(() => undefined);
    },
    [mutate, path, target],
  );
  const moveItem = useCallback(
    async (
      fromSectionId: string,
      toSectionId: string,
      item: TaskItem,
      expectedRevision: string,
    ) => {
      if (!target) throw new Error("Open a task document first.");
      const version = requestRef.current;
      const saved = await invoke<TaskDocument>("save_task_item", {
        path,
        documentPath: target,
        sectionId: toSectionId,
        item,
        expectedRevision,
      });
      if (keyRef.current === key && requestRef.current === version) {
        setTaskDocument(saved);
      }
    },
    [key, path, target],
  );

  return (
    <section className="task-workspace" aria-label={tasksLabel}>
      {!target && (
        <div className="task-empty">
          <strong>Open a task from the library tree</strong>
        </div>
      )}
      {error && <p role="alert" className="task-error">{error}</p>}
      {taskDocument && (
        <TaskDocumentDashboard
          revision={taskDocument.revision}
          sections={taskDocument.sections}
          locale={taskLocale}
          onSaveItem={saveItem}
          onMoveItem={moveItem}
          onAddSection={addSection}
          onDeleteSection={deleteSection}
          onDeleteItem={deleteItem}
          focusRequest={focusRequest?.documentPath === target && focusRequest.documentPath === taskDocument.path ? { sectionId: focusRequest.sectionId, itemId: focusRequest.itemId, token: focusRequest.token } : null}
          onFocusConsumed={onFocusConsumed}
        />
      )}
    </section>
  );
}
