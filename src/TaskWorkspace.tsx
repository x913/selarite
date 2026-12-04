import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  document: TaskDocument;
  moving: boolean;
  onWrite: (write: () => Promise<TaskDocument>) => Promise<TaskDocument>;
  onSnapshot: (document: TaskDocument) => void;
  focusRequest?: { documentPath: string; sectionId?: string; itemId?: string; token: number } | null;
  onFocusConsumed?: (token: number) => void;
};

const currentKey = (path: string, taskPath?: string | null) =>
  `${path}\u0000${taskPath ?? ""}`;

export default function TaskWorkspace(
  {
    path,
    document: taskDocument,
    moving,
    onWrite,
    onSnapshot,
    focusRequest,
    onFocusConsumed,
  }: Props,
) {
  const target = taskDocument.path;
  const key = currentKey(path, target);
  const keyRef = useRef(key);
  const requestRef = useRef(0);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    keyRef.current = key;
    requestRef.current++;
    setError("");
  }, [key]);
  const refresh = useCallback(async () => {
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
      onSnapshot(next);
      setError("");
    } catch (reason) {
      if (version === requestRef.current && keyRef.current === startedKey) {
        setError(String(reason));
      }
    }
  }, [key, onSnapshot, path, target]);
  useEffect(() => {
    if (moving) return;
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
  }, [moving, refresh]);
  const mutate = useCallback(
    async (command: string, payload: Record<string, unknown>) => {
      const startedKey = key;
      const version = requestRef.current;
      const next = await onWrite(() => invoke<TaskDocument>(command, payload));
      if (keyRef.current === startedKey && requestRef.current === version) {
        onSnapshot(next);
      }
      return next;
    },
    [key, onSnapshot, onWrite],
  );
  const addSection = useCallback((title: string, expectedRevision: string) => {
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
      _original: TaskItem | null,
      expectedRevision: string,
    ) => {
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
      _fromSectionId: string,
      toSectionId: string,
      item: TaskItem,
      expectedRevision: string,
    ) => {
      await mutate("save_task_item", {
        path,
        documentPath: target,
        sectionId: toSectionId,
        item,
        expectedRevision,
      });
    },
    [mutate, path, target],
  );

  return (
    <section className="task-workspace" aria-label={tasksLabel} inert={moving || undefined}>
      {error && <p role="alert" className="task-error">{error}</p>}
      <TaskDocumentDashboard
        key={taskDocument.id ?? taskDocument.path}
        revision={taskDocument.revision}
        sections={taskDocument.sections}
        locale={taskLocale}
        onSaveItem={saveItem}
        onMoveItem={moveItem}
        onAddSection={addSection}
        onDeleteSection={deleteSection}
        onDeleteItem={deleteItem}
        onCopyForMcp={async (item) => {
          if (!taskDocument.id || !item.uuid) throw new Error("This task item has no stable MCP UUID yet.");
          await navigator.clipboard.writeText(`Use Selarite MCP read_task with {"task_path":"selarite://task/${taskDocument.id}#item=${item.uuid}"}`);
        }}
        focusRequest={focusRequest?.documentPath === target ? { sectionId: focusRequest.sectionId, itemId: focusRequest.itemId, token: focusRequest.token } : null}
        onFocusConsumed={onFocusConsumed}
      />
    </section>
  );
}
