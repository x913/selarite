import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@astryxdesign/core/Button";
import { pixel, proportional, Table } from "@astryxdesign/core/Table";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Filter,
  GitCommit,
  Link2,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import PopoverSelect from "./PopoverSelect";
import { openTaskCommit, type SourceEntry } from "./desktop";
import { TaskRunDetails, TaskRunUsage } from "./TaskRunUsage";
import "./task-dashboard.css";

export const statusOrder = ["discussion", "planned", "active", "done"] as const;
export type TaskStatus = typeof statusOrder[number];
export const priorityOrder = ["low", "normal", "high"] as const;
export type TaskPriority = typeof priorityOrder[number];
export type TaskCommit = { url: string; message?: string };
export type TaskRun = {
  runId: string;
  model?: string | null;
  durationSeconds?: number | null;
  totalTokens?: number | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  outputTokens?: number | null;
  reasoningOutputTokens?: number | null;
};
export type TaskItem = {
  id: string;
  uuid: string;
  /** Stable public display code (for example P1-001); id remains the storage key. */
  code: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  tags: string[];
  prerequisites: string[];
  aliases?: string[];
  commits?: TaskCommit[];
  runs?: TaskRun[] | null;
};
export type TaskSection = { id: string; code?: string; title: string; items: TaskItem[] };
export type TaskDocument = {
  id: string;
  path: string;
  title: string;
  tags: string[];
  sources: SourceEntry[];
  subtopics: string[];
  created: string;
  updated: string;
  revision: string;
  sections: TaskSection[];
  body: string;
};
export type TaskProgress = { done: number; total: number; percent: number };
export type Task = TaskItem & {
  phase: string;
  revision: string;
  dependencies: string[];
};
export type TaskDraft = {
  title: string;
  phase: string;
  status: TaskStatus;
  priority: TaskPriority;
  tags: string[];
  dependencies: string[];
  commits: TaskCommit[];
};

const copy = {
  en: {
    search: "Title, tag, status, ID…",
    filter: "Filter by status",
    all: "All statuses",
    unfinished: "Except completed",
    item: "Item",
    items: "items",
    title: "Title",
    status: "Status",
    priority: "Priority",
    priorities: { low: "Low", normal: "Normal", high: "High" },
    tags: "Tags",
    dependencies: "Depends on",
    statuses: {
      discussion: "In discussion",
      planned: "Planned",
      active: "In progress",
      done: "Done",
    },
    addTask: "New item",
    copyTask: "Copy item",
    create: "Create",
    editTask: "Edit item",
    addPhase: "New section",
    noTasks: "No items yet",
    noResults: "No matching items",
    progress: "Completed items in this section",
    deletePhase: "Delete section",
    deleteTask: "Delete item",
    addTag: "Add tag",
    removeTag: "Remove tag",
    createTag: "Create tag",
    save: "Save",
    close: "Close",
    leave: "Close without saving",
    sort: "Sort within section",
    sortById: "By ID",
    sortByTitle: "By title",
    sortByStatus: "By status",
    confirm: "Save changes?",
    duplicatePhase: "Section already exists",
    deleteConfirm: "Delete section?",
    deleteWarning: "All items in this section will be deleted.",
    deleteEmpty: "This section has no items.",
    deleteCount: "Items to delete",
    deleteTaskConfirm: "Delete item?",
    deleteTaskWarning: "This item will be removed from the task document.",
    findDependency: "Title or ID",
    cycle: "Would create a circular dependency",
    commits: "Commits",
    addCommit: "Add commit",
    commitUrl: "Commit URL",
    commitMessage: "Message (optional)",
    commitUrlPlaceholder: "https://github.com/.../commit/...",
    removeCommit: "Remove commit",
    openCommit: "Open commit",
    invalidCommitUrl: "Enter a valid commit URL",
    noCommits: "No commits linked yet",
    copyForMcp: "Copy for MCP",
  },
  ru: {
    search: "Название, тег, статус, ID…",
    filter: "Фильтр статуса",
    all: "Все статусы",
    unfinished: "Кроме готовых",
    item: "Пункт",
    items: "пунктов",
    title: "Название",
    status: "Статус",
    priority: "Приоритет",
    priorities: { low: "Низкий", normal: "Обычный", high: "Высокий" },
    tags: "Теги",
    dependencies: "Зависит от",
    statuses: {
      discussion: "На обсуждении",
      planned: "Запланировано",
      active: "В работе",
      done: "Готово",
    },
    addTask: "Новый пункт",
    copyTask: "Копировать пункт",
    create: "Создать",
    editTask: "Редактирование пункта",
    addPhase: "Новая секция",
    noTasks: "Пока нет пунктов",
    noResults: "Пунктов не найдено",
    progress: "Готовые пункты в секции",
    deletePhase: "Удалить секцию",
    deleteTask: "Удалить пункт",
    addTag: "Добавить тег",
    removeTag: "Удалить тег",
    createTag: "Создать тег",
    save: "Сохранить",
    close: "Закрыть",
    leave: "Закрыть без сохранения",
    sort: "Сортировка внутри секции",
    sortById: "По ID",
    sortByTitle: "По названию",
    sortByStatus: "По статусу",
    confirm: "Сохранить изменения?",
    duplicatePhase: "Такая секция уже есть",
    deleteConfirm: "Удалить секцию?",
    deleteWarning: "Все пункты этой секции будут удалены.",
    deleteEmpty: "В этой секции нет пунктов.",
    deleteCount: "Пунктов будет удалено",
    deleteTaskConfirm: "Удалить пункт?",
    deleteTaskWarning: "Пункт будет удалён из документа задачи.",
    findDependency: "Название или ID",
    cycle: "Создаст круговую зависимость",
    commits: "Коммиты",
    addCommit: "Добавить коммит",
    commitUrl: "URL коммита",
    commitMessage: "Сообщение (необязательно)",
    commitUrlPlaceholder: "https://github.com/.../commit/...",
    removeCommit: "Удалить коммит",
    openCommit: "Открыть коммит",
    invalidCommitUrl: "Введите корректный URL коммита",
    noCommits: "Связанных коммитов пока нет",
    copyForMcp: "Копировать для MCP",
  },
};
type Labels = typeof copy.en;
const fold = (value: string) => value.trim().normalize("NFC").toLowerCase();
const statusOptions = (labels: Labels) =>
  statusOrder.map((value) => ({ value, label: labels.statuses[value] }));
const priorityOptions = (labels: Labels) =>
  priorityOrder.map((value) => ({
    value,
    label: labels.priorities[value],
  }));
export const publicTaskCode = (code: string) => {
  const match = code.trim().match(/^([A-Z]+\d*)-(\d+)$/i);
  if (!match) return code;
  const serial = match[2].replace(/^0+/, "");
  if (!serial) return code;
  return `${match[1].toUpperCase()}-${serial.padStart(3, "0")}`;
};
export const projectTaskCode = (code: string, prefix?: string) => {
  return publicTaskCode(code);
};
const publicTaskCodeAliases = (code: string, aliases: string[] = []) => {
  const canonical = projectTaskCode(code);
  const match = canonical.match(/^([A-Z]+\d*)-(\d+)$/);
  if (!match) return [...new Set([canonical, code, ...aliases])];
  const serial = match[2];
  return [...new Set([canonical, code, `${match[1]}-${serial.padStart(5, "0")}`, ...aliases])];
};
const displayCode = (item: Pick<TaskItem, "id" | "code">) =>
  item.code ? projectTaskCode(item.code) : item.id;
const sectionDisplayCode = (section: TaskSection) => {
  if (section.code) return section.code;
  const itemCode = section.items.find((item) => item.code)?.code;
  const prefix = itemCode?.match(/^(P\d+)/)?.[1];
  if (prefix) return prefix;
  const legacyNumber = section.id.match(/^S(\d+)$/i)?.[1];
  return legacyNumber ? `P${Number(legacyNumber)}` : "";
};

export const getTaskProgress = (sections: TaskSection[]): TaskProgress => {
  const items = sections.flatMap((section) => section.items)
    .filter((item) => item.status !== "discussion");
  const total = items.length;
  const done = items.filter((item) => item.status === "done").length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
};

function Modal(
  { title, dismiss, children, actions, error, busy, labels, onSubmit }: {
    title: string;
    dismiss: () => void;
    children: ReactNode;
    actions: ReactNode;
    error: string;
    busy: boolean;
    labels: Labels;
    onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  },
) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>("[data-task-initial-focus]")?.focus();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="task-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) dismiss();
      }}
    >
      <header>
        <h2>{title}</h2>
        <Button
          label={labels.close}
          tooltip={labels.close}
          variant="ghost"
          size="sm"
          isIconOnly
          icon={<X size={16} />}
          onClick={dismiss}
          isDisabled={busy}
          type="button"
        />
      </header>
      <form
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          ) return;
          const target = event.target;
          if (
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLInputElement &&
              (target.getAttribute("role") === "combobox" ||
                target.type === "search")
          ) {
            event.preventDefault();
          }
        }}
      >
        {children}
        {error && <p className="task-error" role="alert">{error}</p>}
        <footer>{actions}</footer>
      </form>
    </dialog>
  );
}

function Tags(
  { tags, catalog, labels, change }: {
    tags: string[];
    catalog: string[];
    labels: Labels;
    change: (tags: string[]) => void;
  },
) {
  const [entry, setEntry] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const listId = useId();
  const needle = fold(entry ?? "");
  const all = [
    ...new Map([...catalog, ...tags].map((tag) => [fold(tag), tag])).values(),
  ];
  const matches = all.filter((tag) => fold(tag).includes(needle));
  const exact = all.some((tag) => fold(tag) === needle);
  const options = [...matches, ...(!exact && needle ? [needle] : [])];
  const add = (tag: string) => {
    if (tag && !tags.some((item) => fold(item) === fold(tag))) {
      change([...tags, tag]);
    }
    setEntry(null);
  };
  return (
    <fieldset>
      <legend className="task-tag-heading">
        <span>{labels.tags}</span>
        <button
          className="task-add-tag"
          type="button"
          title={labels.addTag}
          aria-label={labels.addTag}
          onClick={() => {
            setEntry("");
            setTimeout(() => input?.focus());
          }}
        >
          <Plus size={15} />
        </button>
        {tags.length > 0 && (
          <span className="task-chips">
            {tags.map((tag) => (
              <span key={tag}>
                #{tag}
                <button
                  type="button"
                  title={`${labels.removeTag} ${tag}`}
                  aria-label={`${labels.removeTag} ${tag}`}
                  onClick={() => change(tags.filter((item) => item !== tag))}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </span>
        )}
      </legend>
      {entry !== null && (
        <div className="task-tag-input">
          <input
            ref={setInput}
            autoFocus
            value={entry}
            role="combobox"
            aria-label={labels.tags}
            aria-controls={listId}
            aria-expanded={Boolean(options.length)}
            onChange={(event) => {
              setEntry(event.target.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                setEntry(null);
              }
              if (event.key === "ArrowDown" && options.length) {
                setSelected((value) => (value + 1) % options.length);
              }
              if (event.key === "ArrowUp" && options.length) {
                setSelected((value) =>
                  (value - 1 + options.length) % options.length
                );
              }
              if (
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                if (options[selected]) add(options[selected]);
              }
            }}
          />
          {options.length > 0 && (
            <div id={listId} className="task-tag-matches" role="listbox">
              {options.map((option, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={tags.some((tag) => fold(tag) === fold(option))}
                  className={index === selected ? "is-highlighted" : ""}
                  key={option}
                  onMouseEnter={() =>
                    setSelected(index)}
                  onClick={() =>
                    add(option)}
                >
                  {exact || index < matches.length ? `#${option}` : (
                    <>
                      <Plus size={12} />
                      {labels.createTag} #{option}
                    </>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}

function TaskTagsCell({ tags }: { tags: string[] }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(tags.length);
  const [firstChipWidth, setFirstChipWidth] = useState<number | null>(null);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    const container = triggerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const calculate = () => {
      const available = container.clientWidth;
      const chips = Array.from(measure.querySelectorAll<HTMLElement>('[data-tag-measure]'));
      const widths = chips.map((chip) => chip.offsetWidth);
      const gap = 4;
      const countWidths = new Map(
        Array.from(measure.querySelectorAll<HTMLElement>('[data-tag-count-measure]'))
          .map((badge) => [Number(badge.dataset.tagCountMeasure), badge.offsetWidth]),
      );
      const countWidth = (count: number) => countWidths.get(count) ?? 0;
      if (!tags.length || !available) {
        setVisibleCount(tags.length);
        setFirstChipWidth(null);
        return;
      }
      const prefixWidths = [0];
      widths.forEach((width) => prefixWidths.push(prefixWidths[prefixWidths.length - 1] + width));
      const allWidth = prefixWidths[tags.length] + Math.max(0, tags.length - 1) * gap;
      let fit = allWidth <= available ? tags.length : 0;
      for (let count = tags.length - 1; count >= 1 && fit === 0; count -= 1) {
        const hidden = tags.length - count;
        const total = prefixWidths[count]
          + Math.max(0, count - 1) * gap
          + (hidden ? gap + countWidth(hidden) : 0);
        if (total <= available) {
          fit = count;
          break;
        }
      }
      if (fit === 0) fit = 1;
      const hidden = tags.length - fit;
      const reserved = hidden ? gap + countWidth(hidden) : 0;
      const naturalWidth = widths[0] ?? 0;
      setVisibleCount(fit);
      setFirstChipWidth(fit === 1 && hidden ? Math.max(20, available - reserved) : naturalWidth);
    };
    calculate();
    const observer = new ResizeObserver(calculate);
    observer.observe(container);
    return () => observer.disconnect();
  }, [tags]);

  useEffect(() => {
    if (!open) return;
    const reposition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(320, window.innerWidth - 16);
      const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
      const below = Math.max(40, window.innerHeight - rect.bottom - 8);
      const above = Math.max(40, rect.top - 8);
      const maxHeight = Math.min(240, Math.max(below, above));
      const showAbove = below < Math.min(160, maxHeight) && above > below;
      setMenuPosition({
        top: showAbove ? Math.max(8, rect.top - maxHeight - 4) : rect.bottom + 4,
        left,
        maxHeight,
      });
    };
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
    };
    reposition();
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);

  if (!tags.length) return <div className="task-item-tags" aria-hidden="true" />;
  const hiddenCount = tags.length - visibleCount;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="task-item-tags"
        aria-label={tags.join(", ")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={(event) => { event.stopPropagation(); setOpen((value) => !value); }}
      >
        {tags.slice(0, visibleCount).map((tag, index) => (
          <span
            className="task-item-tags-chip"
            key={`${tag}-${index}`}
            style={index === 0 && firstChipWidth !== null ? { maxWidth: firstChipWidth } : undefined}
            title={`#${tag}`}
          >
            #{tag}
          </span>
        ))}
        {hiddenCount > 0 && <span className="task-item-tags-more">+{hiddenCount}</span>}
      </button>
      <div ref={measureRef} className="task-item-tags-measure" aria-hidden="true">
        {tags.map((tag, index) => <span data-tag-measure key={`${tag}-${index}`}>#{tag}</span>)}
        {Array.from({ length: tags.length }, (_, index) => (
          <span data-tag-count-measure={index + 1} key={`count-${index}`}>+{index + 1}</span>
        ))}
      </div>
      {open && menuPosition && createPortal(
        <div
          ref={menuRef}
          className="task-item-tags-popover"
          role="dialog"
          aria-label="Tags"
          style={{ top: menuPosition.top, left: menuPosition.left, maxHeight: menuPosition.maxHeight }}
        >
          {tags.map((tag, index) => <span key={`${tag}-${index}`}>#{tag}</span>)}
        </div>,
        document.body,
      )}
    </>
  );
}

function blockedDependencies(tasks: Task[], original: Task | null) {
  const blocked = new Set<string>();
  if (!original) return blocked;
  const successors = new Map<string, string[]>();
  for (const task of tasks) {
    for (const dependency of task.dependencies) {
      successors.set(dependency, [
        ...(successors.get(dependency) ?? []),
        task.id,
      ]);
    }
  }
  const pending = [original.id];
  while (pending.length) {
    const id = pending.pop()!;
    if (blocked.has(id)) continue;
    blocked.add(id);
    pending.push(...(successors.get(id) ?? []));
  }
  return blocked;
}

const taskCommits = (item: Pick<TaskItem, "commits">): TaskCommit[] =>
  Array.isArray(item.commits) ? item.commits : [];

const validCommitUrl = (value: string) => {
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/+$/, "");
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || !/(^|\/)(?:-\/)?commits?\/[0-9a-f]{7,64}$/i.test(path)) return null;
    return parsed;
  } catch {
    return null;
  }
};

const commitLabel = (commit: TaskCommit) => {
  const hash = validCommitUrl(commit.url)?.pathname.replace(/\/+$/, "").split("/").at(-1);
  return hash ? hash.slice(0, 12) : commit.url;
};

function CommitEditor({
  commits,
  labels,
  change,
  onPendingChange,
}: {
  commits: TaskCommit[];
  labels: Labels;
  change: (commits: TaskCommit[]) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [commitError, setCommitError] = useState("");
  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    } else if (
      event.key === "Enter" &&
      !event.nativeEvent.isComposing &&
      event.nativeEvent.keyCode !== 229
    ) {
      event.preventDefault();
      add();
    }
  };
  const add = () => {
    const value = url.trim();
    if (!validCommitUrl(value)) {
      setCommitError(labels.invalidCommitUrl);
      return;
    }
    const existing = commits.find((commit) => commit.url === value);
    const next = existing
      ? { ...existing, ...(message.trim() ? { message: message.trim() } : {}) }
      : { url: value, ...(message.trim() ? { message: message.trim() } : {}) };
    change([next, ...commits.filter((commit) => commit !== existing)]);
    setUrl("");
    setMessage("");
    setCommitError("");
    setAdding(false);
    onPendingChange(false);
  };
  const cancel = () => { setAdding(false); setUrl(""); setMessage(""); setCommitError(""); onPendingChange(false); };
  return (
    <fieldset className="task-commits">
      <legend>
        <span>{labels.commits}</span>
        <button
          type="button"
          className="task-commit-add"
          title={labels.addCommit}
          aria-label={labels.addCommit}
          onClick={() => { setAdding(true); setCommitError(""); onPendingChange(true); }}
        ><Plus size={15} /></button>
      </legend>
      {adding && (
        <div className="task-commit-form">
          <input
            autoFocus
            type="url"
            value={url}
            placeholder={labels.commitUrlPlaceholder}
            aria-label={labels.commitUrl}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <input
            value={message}
            placeholder={labels.commitMessage}
            aria-label={labels.commitMessage}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <span className="task-commit-form-actions">
            <Button label={labels.addCommit} tooltip={labels.addCommit} variant="primary" size="sm" isIconOnly icon={<Check size={14} />} onClick={add} type="button" />
            <Button label={labels.close} tooltip={labels.close} variant="ghost" size="sm" isIconOnly icon={<X size={14} />} onClick={cancel} type="button" />
          </span>
          {commitError && <span className="task-commit-error" role="alert">{commitError}</span>}
        </div>
      )}
      {!adding && commitError && <span className="task-commit-error" role="alert">{commitError}</span>}
      {commits.length > 0 ? (
        <div className="task-commit-list" aria-label={labels.commits}>
          {commits.map((commit) => (
            <div className="task-commit-row" key={`${commit.url}-${commit.message ?? ""}`}>
              <button
                className="task-commit-link"
                type="button"
                title={labels.openCommit}
                onClick={async () => {
                  try { await openTaskCommit(commit.url); }
                  catch (reason) { setCommitError(String(reason)); }
                }}
              >
                <code>{commitLabel(commit)}</code>
                {commit.message && <span>{commit.message}</span>}
              </button>
              <button
                type="button"
                className="task-commit-remove"
                title={labels.removeCommit}
                aria-label={`${labels.removeCommit} ${commitLabel(commit)}`}
                onClick={() => change(commits.filter((value) => value !== commit))}
              ><X size={13} /></button>
            </div>
          ))}
        </div>
      ) : !adding ? <p className="task-commits-empty">{labels.noCommits}</p> : null}
    </fieldset>
  );
}

function Editor({
  original,
  copyMode = false,
  initial,
  tasks,
  sections,
  catalog,
  labels,
  save,
  close,
}: {
  original: Task | null;
  copyMode?: boolean;
  initial: TaskDraft;
  tasks: Task[];
  sections: Array<{ id: string; title: string }>;
  catalog: string[];
  labels: Labels;
  save: (draft: TaskDraft, original: Task | null) => Promise<void>;
  close: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [newSection, setNewSection] = useState("");
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const [pendingCommit, setPendingCommit] = useState(false);
  const phase = draft.phase || newSection.trim();
  const choices = tasks.filter((task) =>
    task.id !== original?.id &&
    fold(`${publicTaskCodeAliases(task.code, task.aliases).join(" ")} ${task.title}`).includes(fold(query))
  );
  const blocked = blockedDependencies(tasks, original);
  const valid = Boolean(draft.title.trim() && phase);
  const dismiss = () => {
    if (confirm) setConfirm(false);
    else if (JSON.stringify({ ...draft, phase }) !== JSON.stringify(initial)) {
      setConfirm(true);
    } else close();
  };
  const performSave = async () => {
    if (!valid || busyRef.current || pendingCommit) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await save({
        ...draft,
        title: draft.title.trim(),
        phase,
        dependencies: [...new Set(draft.dependencies)],
      }, original);
      close();
    } catch (reason) {
      setError(String(reason));
      busyRef.current = false;
      setBusy(false);
      setConfirm(false);
    }
  };
  useEffect(() => {
    if (confirm) saveButtonRef.current?.focus();
  }, [confirm]);
  return (
    <Modal
      labels={labels}
      title={confirm
        ? labels.confirm
        : original
        ? `${labels.editTask} · ${displayCode(original)}`
        : copyMode
        ? labels.copyTask
        : labels.addTask}
      dismiss={dismiss}
      busy={busy}
      error={error}
      onSubmit={(event) => {
        event.preventDefault();
        void performSave();
      }}
      actions={
        <>
          {confirm && (
            <Button
              label={labels.leave}
              tooltip={labels.leave}
              variant="secondary"
              size="sm"
              onClick={close}
              isDisabled={busy}
              type="button"
            />
          )}
          <Button
            ref={saveButtonRef}
            label={labels.save}
            tooltip={labels.save}
            variant="primary"
            size="sm"
            isIconOnly
            icon={<Check size={17} />}
            type="submit"
            isDisabled={!valid || busy || pendingCommit}
          />
        </>
      }
    >
      <fieldset className="task-editor-body" disabled={busy} hidden={confirm}>
          <div className="task-fields">
            <label>
              {labels.title}
              <input
                autoFocus
                data-task-initial-focus
                value={draft.title}
                onChange={(event) =>
                  setDraft({ ...draft, title: event.target.value })}
              />
            </label>
            <label>
              {labels.status}
              <PopoverSelect
                ariaLabel={labels.status}
                value={draft.status}
                options={statusOptions(labels)}
                onChange={(value) =>
                  setDraft({ ...draft, status: value as TaskStatus })}
              />
            </label>
            <label>
              {labels.priority}
              <PopoverSelect
                ariaLabel={labels.priority}
                value={draft.priority}
                options={priorityOptions(labels)}
                onChange={(value) =>
                  setDraft({ ...draft, priority: value as TaskPriority })}
              />
            </label>
            <label>
              Section{sections.length
                ? (
                  <PopoverSelect
                    ariaLabel="Section"
                    value={draft.phase}
                    options={sections.map((section) => ({
                      value: section.id,
                      label: section.title,
                    }))}
                    placeholder="Section"
                    onChange={(value) => setDraft({ ...draft, phase: value })}
                  />
                )
                : (
                  <input
                    value={newSection}
                    placeholder="Section"
                    onChange={(event) => setNewSection(event.target.value)}
                  />
                )}
            </label>
          </div>
          <Tags
            tags={draft.tags}
            catalog={catalog}
            labels={labels}
            change={(tags) => setDraft({ ...draft, tags })}
          />
          <fieldset>
            <legend>{labels.dependencies}</legend>
            <input
              type="search"
              placeholder={labels.findDependency}
              aria-label={labels.findDependency}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="task-dep-options">
              {choices.map((task) => {
                const checked = draft.dependencies.includes(task.id);
                return (
                  <label
                    key={task.id}
                    title={!checked && blocked.has(task.id)
                      ? labels.cycle
                      : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && blocked.has(task.id)}
                      onChange={() =>
                        setDraft({
                          ...draft,
                          dependencies: checked
                            ? draft.dependencies.filter((id) => id !== task.id)
                            : [...draft.dependencies, task.id],
                        })}
                    />
                    <code>{displayCode(task)}</code>
                    {task.title}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <CommitEditor
            commits={draft.commits}
            labels={labels}
            change={(commits) => setDraft({ ...draft, commits })}
            onPendingChange={setPendingCommit}
          />
      </fieldset>
    </Modal>
  );
}

function Confirm(
  { title, message, confirmLabel, labels, onConfirm, close }: {
    title: string;
    message: string;
    confirmLabel: string;
    labels: Labels;
    onConfirm: () => Promise<void>;
    close: () => void;
  },
) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const performConfirm = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      close();
    } catch (reason) {
      setError(String(reason));
      busyRef.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    confirmButtonRef.current?.focus();
  }, []);
  return (
    <Modal
      labels={labels}
      title={title}
      dismiss={close}
      busy={busy}
      error={error}
      onSubmit={(event) => {
        event.preventDefault();
        void performConfirm();
      }}
      actions={
        <>
          <Button
            ref={confirmButtonRef}
            label={confirmLabel}
            tooltip={confirmLabel}
            variant="primary"
            size="sm"
            isIconOnly
            icon={<Trash2 size={17} />}
            type="submit"
            isDisabled={busy}
          />
        </>
      }
    >
      <div className="task-editor-body">
        <p>{message}</p>
      </div>
    </Modal>
  );
}

function CommitPopover({
  item,
  labels,
  onError,
}: {
  item: TaskItem;
  labels: Labels;
  onError: (message: string) => void;
}) {
  const commits = taskCommits(item);
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; right: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const reposition = () => {
      const rect = ref.current?.getBoundingClientRect();
      if (rect) {
        const height = Math.min(190, window.innerHeight - 16);
        const top = rect.bottom + 4 + height <= window.innerHeight
          ? rect.bottom + 4
          : Math.max(8, rect.top - height - 4);
        setMenuPosition({ top, right: Math.max(8, window.innerWidth - rect.right) });
      }
    };
    reposition();
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);
  if (!commits.length) return null;
  return (
    <span className="task-commit-popover-wrap" ref={ref}>
      <Button
        label={labels.commits}
        tooltip={labels.commits}
        variant="ghost"
        size="sm"
        isIconOnly
        aria-expanded={open}
        aria-haspopup="dialog"
        icon={<GitCommit size={15} />}
        onClick={(event) => { event.stopPropagation(); setOpen((value) => !value); }}
      />
      {commits.length > 1 && <span className="task-commit-count" aria-hidden="true">{commits.length}</span>}
      {open && menuPosition && createPortal(
        <div ref={menuRef} className="task-commit-popover" role="dialog" aria-label={labels.commits} style={{ top: menuPosition.top, right: menuPosition.right }}>
          {commits.map((commit) => (
            <button
              type="button"
              className="task-commit-popover-row"
              key={`${commit.url}-${commit.message ?? ""}`}
              onClick={async (event) => {
                event.stopPropagation();
                try {
                  await openTaskCommit(commit.url);
                  setOpen(false);
                } catch (reason) {
                  onError(String(reason));
                }
              }}
            >
              <code>{commitLabel(commit)}</code>
              <span>{commit.message || commit.url}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}

type DashboardProps = {
  sections: TaskSection[];
  revision: string;
  locale?: keyof typeof copy;
  onSaveItem: (
    sectionId: string,
    item: TaskItem,
    original: TaskItem | null,
    expectedRevision: string,
  ) => Promise<void>;
  onMoveItem?: (
    fromSectionId: string,
    toSectionId: string,
    item: TaskItem,
    expectedRevision: string,
  ) => Promise<void>;
  onAddSection: (title: string, expectedRevision: string) => Promise<void>;
  onDeleteSection: (
    section: TaskSection,
    expectedRevision: string,
  ) => Promise<void>;
  onDeleteItem?: (
    section: TaskSection,
    item: TaskItem,
    expectedRevision: string,
  ) => Promise<void>;
  onCopyForMcp?: (item: TaskItem) => Promise<void>;
  focusRequest?: { sectionId?: string; itemId?: string; token: number } | null;
  onFocusConsumed?: (token: number) => void;
};
export function TaskDocumentDashboard(
  {
    sections,
    revision,
    locale = "en",
    onSaveItem,
    onMoveItem,
    onAddSection,
    onDeleteSection,
    onDeleteItem,
    onCopyForMcp,
    focusRequest,
    onFocusConsumed,
  }: DashboardProps,
) {
  const labels = copy[locale];
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<"id" | "title" | "status">("id");
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [editor, setEditor] = useState<
    { section: TaskSection; item: TaskItem | null; revision: string; copyMode?: boolean } | null
  >(null);
  const [newSection, setNewSection] = useState(false);
  const [deleteSection, setDeleteSection] = useState<
    { section: TaskSection; revision: string } | null
  >(null);
  const [deleteItem, setDeleteItem] = useState<
    { section: TaskSection; item: TaskItem; revision: string } | null
  >(null);
  const [inlineError, setInlineError] = useState("");
  const [inlineNotice, setInlineNotice] = useState("");
  const flat = sections.flatMap((section) =>
    section.items.map((item) => ({
      ...item,
      code: item.code || (() => {
        const prefix = sectionDisplayCode(section);
        const number = item.id.match(/(\d+)$/)?.[1];
        return prefix && number ? projectTaskCode(`${prefix}-${number}`) : item.id;
      })(),
      phase: section.title,
      revision: "",
      dependencies: item.prerequisites,
    }))
  );
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const catalog = [
    ...new Map(flat.flatMap((item) => item.tags).map((tag) => [fold(tag), tag]))
      .values(),
  ];
  const itemById = new Map(flat.map((item) => [item.id, item]));
  const ownerByItemId = new Map(
    sections.flatMap((section) =>
      section.items.map((item) => [item.id, { section, item }] as const)
    ),
  );
  const focusedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusRequest || focusedRef.current === String(focusRequest.token)) return;
    const owner = focusRequest.itemId ? ownerByItemId.get(focusRequest.itemId) : undefined;
    if (owner) {
      focusedRef.current = String(focusRequest.token);
      openEditor(owner.section, owner.item);
      onFocusConsumed?.(focusRequest.token);
      return;
    }
    if (focusRequest.sectionId) {
      const section = sections.find(value => value.id === focusRequest.sectionId);
      if (!section) return;
      focusedRef.current = String(focusRequest.token);
      setCollapsed(current => {
        if (!current.has(section.id)) return current;
        const next = new Set(current);
        next.delete(section.id);
        return next;
      });
      window.requestAnimationFrame(() => Array.from(document.querySelectorAll<HTMLElement>("[data-task-section-id]")).find(node => node.dataset.taskSectionId === section.id)?.scrollIntoView({ behavior: "smooth", block: "center" }));
      onFocusConsumed?.(focusRequest.token);
    }
  }, [focusRequest, ownerByItemId, onFocusConsumed, sections]);
  const codeWidth = Math.min(
    132,
    Math.max(
      68,
      flat.reduce(
        (max, item) => Math.max(max, displayCode(item).length * 7 + 18),
        0,
      ),
    ),
  );
  const tagsWidth = 180;
  const dependenciesWidth = Math.min(
    180,
    Math.max(
      labels.dependencies.length * 7 + 24,
      flat.reduce(
        (max, item) => item.dependencies.reduce((dependencyMax, id) => {
          const dependency = itemById.get(id);
          return Math.max(
            dependencyMax,
            (dependency ? displayCode(dependency) : id).length * 7 + 24,
          );
        }, max),
        0,
      ),
    ),
  );
  const taskColumns = [
    {
      key: "code",
      header: "ID",
      width: pixel(codeWidth),
      renderCell: (item: TaskItem) => (
        <code className="task-item-code">{displayCode(item)}</code>
      ),
    },
    {
      key: "title",
      header: labels.item,
      width: proportional(4, { minWidth: 170 }),
      renderCell: (item: TaskItem) => (
        <div className="task-item-main">
          <button type="button" data-task-id={item.id} title={item.title} onClick={() => { const owner = ownerByItemId.get(item.id); if (owner) openEditor(owner.section, owner.item); }}><strong>{item.title}</strong></button>
          <TaskRunDetails item={item} locale={locale} />
        </div>
      ),
    },
    {
      key: "status",
      header: labels.status,
      width: pixel(124),
      renderCell: (item: TaskItem) => (
        <span className={`task-status ${item.status}`}>
          <PopoverSelect
            className="task-inline-select"
            ariaLabel={`${labels.status} ${displayCode(item)}`}
            value={item.status}
            options={statusOptions(labels)}
            trigger={
              <>
                <i aria-hidden="true" />
                <span>{labels.statuses[item.status]}</span>
              </>
            }
            onChange={(value) => {
              setInlineError("");
              const owner = ownerByItemId.get(item.id);
              if (!owner) return;
              void onSaveItem(
                owner.section.id,
                { ...item, status: value as TaskStatus },
                item,
                revision,
              ).catch((reason) => setInlineError(String(reason)));
            }}
          />
        </span>
      ),
    },
    {
      key: "priority",
      header: labels.priority,
      width: pixel(84),
      renderCell: (item: TaskItem) => (
        <PopoverSelect
          className="task-inline-select task-priority"
          ariaLabel={`${labels.priority} ${displayCode(item)}`}
          value={item.priority}
          options={priorityOptions(labels)}
          onChange={(value) => {
            setInlineError("");
            const owner = ownerByItemId.get(item.id);
            if (!owner) return;
            void onSaveItem(
              owner.section.id,
              { ...item, priority: value as TaskPriority },
              item,
              revision,
            ).catch((reason) => setInlineError(String(reason)));
          }}
        />
      ),
    },
    {
      key: "tags",
      header: labels.tags,
      width: pixel(tagsWidth),
      renderCell: (item: TaskItem) => <TaskTagsCell tags={item.tags} />,
    },
    {
      key: "dependencies",
      header: labels.dependencies,
      width: pixel(dependenciesWidth),
      renderCell: (item: TaskItem) => (
        <div className="task-item-dependencies">
          {item.prerequisites.map((id) => {
            const target = itemById.get(id);
            if (!target) return <code key={id}>{id}</code>;
            const owner = ownerByItemId.get(id);
            return (
              <button
                className="task-link"
                type="button"
                key={id}
                title={target.title}
                onClick={() => {
                  if (owner) openEditor(owner.section, owner.item);
                }}
              >
                {displayCode(target)}
              </button>
            );
          })}
        </div>
      ),
    },
    {
      key: "actions",
      header: "",
      width: pixel((onDeleteItem ? 68 : 38) + (onCopyForMcp ? 38 : 0) + 28),
      renderCell: (item: TaskItem) => (
        <span className="task-section-actions task-item-actions">
          <CommitPopover
            item={item}
            labels={labels}
            onError={(message) => setInlineError(message)}
          />
          <Button
            label={labels.copyTask}
            tooltip={labels.copyTask}
            variant="ghost"
            size="sm"
            isIconOnly
            icon={<Copy size={15} />}
            onClick={() => {
              const owner = ownerByItemId.get(item.id);
              if (owner) openEditor(owner.section, owner.item, true);
            }}
          />
          {onCopyForMcp && (
            <Button
              label={labels.copyForMcp}
              tooltip={labels.copyForMcp}
              variant="ghost"
              size="sm"
              isIconOnly
              icon={<Link2 size={15} />}
              onClick={() => {
                setInlineError("");
                setInlineNotice("");
                void onCopyForMcp(item)
                  .then(() => setInlineNotice(labels.copyForMcp + " ✓"))
                  .catch((reason) => setInlineError(String(reason)));
              }}
            />
          )}
          {onDeleteItem && (
            <Button
              label={labels.deleteTask}
              tooltip={labels.deleteTask}
              variant="ghost"
              size="sm"
              isIconOnly
              icon={<Trash2 size={15} />}
              onClick={() => {
                const owner = ownerByItemId.get(item.id);
                if (owner) setDeleteItem({ section: owner.section, item: owner.item, revision });
              }}
            />
          )}
        </span>
      ),
    },
  ];
  const visible = (item: Task) =>
    (filter === "unfinished"
      ? item.status !== "done"
      : filter === "all" || filter === item.status) &&
    terms.every((term) =>
      fold(
        [
          ...publicTaskCodeAliases(item.code, item.aliases),
          displayCode(item),
          item.id,
          item.title,
          item.phase,
          labels.statuses[item.status],
          ...item.tags,
          ...item.dependencies,
          ...item.dependencies.map((id) => {
            const prerequisite = flat.find((candidate) => candidate.id === id);
            return prerequisite
              ? publicTaskCodeAliases(prerequisite.code, prerequisite.aliases).join(" ")
              : id;
          }),
        ].join(" "),
      ).includes(term)
    );
  const openEditor = (section: TaskSection, item: TaskItem | null, copyMode = false) =>
    setEditor({ section, item, revision, copyMode });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey ||
        editor || newSection || deleteSection || deleteItem
      ) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('dialog, [role="dialog"]') || target?.isContentEditable
      ) return;
      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        setNewSection(true);
      }
      if (event.key.toLowerCase() === "t") {
        event.preventDefault();
        const section = sections[0];
        if (section) openEditor(section, null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    deleteItem,
    deleteSection,
    editor,
    newSection,
    sections,
  ]);
  return (
    <section className="task-dashboard" aria-label={labels.item}>
      <div className="task-toolbar">
        <span className="task-add-menu">
          <PopoverSelect
            value=""
            ariaLabel={labels.create}
            actionMenu
            trigger={<Plus size={17} />}
            options={[{ value: "section", label: labels.addPhase }, {
              value: "task",
              label: labels.addTask,
            }]}
            onChange={(value) => {
              if (value === "section") setNewSection(true);
              else {
                const section = sections[0];
                if (section) openEditor(section, null);
              }
            }}
          />
        </span>
        <label className="task-search">
          <Search size={15} />
          <input
            type="search"
            placeholder={labels.search}
            aria-label={labels.search}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label>
          <Filter size={15} />
          <PopoverSelect
            ariaLabel={labels.filter}
            value={filter}
            options={[{ value: "all", label: labels.all }, {
              value: "unfinished",
              label: labels.unfinished,
            }, ...statusOptions(labels)]}
            onChange={setFilter}
          />
        </label>
        <label>
          <PopoverSelect
            ariaLabel={labels.sort}
            value={sort}
            options={[{ value: "id", label: labels.sortById }, {
              value: "title",
              label: labels.sortByTitle,
            }, { value: "status", label: labels.sortByStatus }]}
            onChange={(value) => setSort(value as typeof sort)}
          />
        </label>
      </div>
      <div className="task-sections">
        {sections.map((section) => {
          const items = section.items.filter((item) =>
            visible({
              ...item,
              phase: section.title,
              revision: "",
              dependencies: item.prerequisites,
            })
          ).sort((a, b) =>
            sort === "title"
              ? a.title.localeCompare(b.title)
              : sort === "status"
              ? statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status)
              : displayCode(a).localeCompare(displayCode(b), undefined, { numeric: true })
          );
          const sectionProgress = getTaskProgress([section]);
          const isCollapsed = collapsed.has(section.id);
          return (
            <section className="task-section" key={section.id} data-task-section-id={section.id}>
              <header className="task-section-heading">
                <div className="task-section-leading">
                  <button
                    className="task-section-toggle"
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(section.id)) next.delete(section.id);
                        else next.add(section.id);
                        return next;
                      })}
                  >
                    {isCollapsed
                      ? <ChevronDown aria-hidden="true" size={13} />
                      : <ChevronUp aria-hidden="true" size={13} />}
                    <span>{sectionDisplayCode(section) && <code className="task-section-code">{sectionDisplayCode(section)}</code>}{section.title}</span>
                  </button>
                  <Button
                    label={labels.addTask}
                    tooltip={labels.addTask}
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    icon={<Plus size={15} />}
                    onClick={() => openEditor(section, null)}
                  />
                </div>
                <TaskRunUsage items={section.items} locale={locale} className="task-section-run-totals" />
                {sectionProgress.total > 0 && (
                  <span className="task-progress" title={labels.progress}>
                    {`${sectionProgress.done}/${sectionProgress.total}`}
                    <progress
                      aria-label={labels.progress}
                      value={sectionProgress.done}
                      max={sectionProgress.total}
                    />
                  </span>
                )}
                <span className="task-section-actions">
                  <Button
                    label={labels.deletePhase}
                    tooltip={labels.deletePhase}
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    icon={<Trash2 size={15} />}
                    onClick={() => setDeleteSection({ section, revision })}
                  />
                </span>
              </header>
              {!isCollapsed && (
                <div
                  className="task-items"
                  onClick={(event) => {
                    const target = event.target as HTMLElement;
                    if (
                      target.closest(
                        "button, input, select, [role=combobox], [role=option]",
                      )
                    ) return;
                    const row = target.closest("tr");
                    const id = row?.querySelector<HTMLElement>(
                      "[data-task-id]",
                    )?.dataset.taskId;
                    const item = id
                      ? section.items.find((value) => value.id === id)
                      : undefined;
                    if (item) openEditor(section, item);
                  }}
                >
                  {items.length > 0 && (
                    <Table<TaskItem>
                      data={items}
                      idKey="id"
                      density="compact"
                      dividers="rows"
                      hasHover
                      textOverflow="wrap"
                      columns={taskColumns}
                    />
                  )}
                  {!items.length && (
                    <p className="task-muted">
                      {terms.length || filter !== "all"
                        ? labels.noResults
                        : labels.noTasks}
                    </p>
                  )}
                </div>
              )}
            </section>
          );
        })}
        {!sections.length && (
          <div className="task-empty">
            <p>{labels.noTasks}</p>
          </div>
        )}
      </div>
      {editor && (
        <Editor
          original={editor.item
            && !editor.copyMode
            ? {
              ...editor.item,
              phase: editor.section.id,
              revision: "",
              dependencies: editor.item.prerequisites,
              commits: taskCommits(editor.item),
            }
            : null}
          initial={{
            title: editor.item
              ? `${editor.item.title}${editor.copyMode ? " - копия" : ""}`
              : "",
            phase: editor.section.id,
            status: editor.item?.status ?? "planned",
            priority: editor.item?.priority ?? "normal",
            tags: editor.item?.tags ?? [],
            dependencies: editor.item?.prerequisites ?? [],
            commits: editor.copyMode ? [] : taskCommits(editor.item ?? { commits: [] }),
          }}
          tasks={flat}
          sections={sections.map((section) => ({
            id: section.id,
            title: section.title,
          }))}
          catalog={catalog}
          labels={labels}
          copyMode={Boolean(editor.copyMode)}
          save={async (draft, original) => {
            const item = {
              id: original?.id ?? "",
              uuid: original?.uuid ?? "",
              code: original?.code ?? "",
              title: draft.title,
              status: draft.status,
              priority: draft.priority,
              tags: draft.tags,
              prerequisites: draft.dependencies,
              aliases: original?.aliases,
              commits: draft.commits,
            } satisfies TaskItem;
            const target = sections.find((section) =>
              section.id === draft.phase
            );
            if (
              original && target && target.id !== editor.section.id &&
              onMoveItem
            ) {
              return onMoveItem(
                editor.section.id,
                target.id,
                item,
                editor.revision,
              );
            }
            return onSaveItem(
              target?.id ?? editor.section.id,
              item,
              original ? editor.item : null,
              editor.revision,
            );
          }}
          close={() => setEditor(null)}
        />
      )} {newSection && (
        <NewSection
          labels={labels}
          sections={sections}
          onAdd={(title) => onAddSection(title, revision)}
          close={() => setNewSection(false)}
        />
      )} {deleteSection && (
        <Confirm
          labels={labels}
          title={`${labels.deleteConfirm} · ${deleteSection.section.title}`}
          message={deleteSection.section.items.length
            ? `${labels.deleteCount}: ${deleteSection.section.items.length}. ${labels.deleteWarning}`
            : labels.deleteEmpty}
          confirmLabel={labels.deletePhase}
          onConfirm={() =>
            onDeleteSection(deleteSection.section, deleteSection.revision)}
          close={() => setDeleteSection(null)}
        />
      )} {deleteItem && onDeleteItem && (
        <Confirm
          labels={labels}
          title={`${labels.deleteTaskConfirm} · ${displayCode(deleteItem.item)}`}
          message={labels.deleteTaskWarning}
          confirmLabel={labels.deleteTask}
          onConfirm={() =>
            onDeleteItem(
              deleteItem.section,
              deleteItem.item,
              deleteItem.revision,
            )}
          close={() => setDeleteItem(null)}
        />
      )}
      {inlineError && <p className="task-error" role="alert">{inlineError}</p>}
      {inlineNotice && <p className="task-notice" role="status">{inlineNotice}</p>}
    </section>
  );
}

function NewSection(
  { labels, sections, onAdd, close }: {
    labels: Labels;
    sections: TaskSection[];
    onAdd: (name: string) => Promise<void>;
    close: () => void;
  },
) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const valid = Boolean(name.trim()) &&
    !sections.some((section) => fold(section.title) === fold(name));
  const performAdd = async () => {
    if (!valid || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await onAdd(name.trim());
      close();
    } catch (reason) {
      setError(String(reason));
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal
      labels={labels}
      title={labels.addPhase}
      dismiss={close}
      busy={busy}
      error={error}
      onSubmit={(event) => {
        event.preventDefault();
        void performAdd();
      }}
      actions={
        <Button
          label={labels.save}
          tooltip={labels.save}
          variant="primary"
          size="sm"
          isIconOnly
          icon={<Check size={17} />}
          isDisabled={!valid || busy}
          type="submit"
        />
      }
    >
      <div className="task-editor-body">
        <label>
          {labels.title}
          <input
            autoFocus
            data-task-initial-focus
            disabled={busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </div>
    </Modal>
  );
}
