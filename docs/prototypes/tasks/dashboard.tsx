import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { ChevronDown, FileText, FolderOpen, ListChecks } from "lucide-react";
import {
  TaskDocumentDashboard,
  type TaskItem,
  type TaskSection,
} from "../../../src/TaskDashboard";
import "../../../src/popover-select.css";
import icon from "../../../src-tauri/icons/icon.png";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "../../../src/task-dashboard.css";
import "./dashboard.css";

const initialSections: TaskSection[] = [
  {
    id: "mechanics",
    title: "Базовые механики",
    items: [
      {
        id: "mechanics-1",
        code: "P1-00001",
        title: "Реализовать диалоги NPC",
        status: "done",
        priority: "normal",
        tags: ["диалоги", "npc"],
        prerequisites: [],
      },
      {
        id: "mechanics-2",
        code: "P1-00002",
        title: "Реализовать работу NPC",
        status: "active",
        priority: "high",
        tags: ["npc", "npcwork"],
        prerequisites: [],
      },
    ],
  },
  {
    id: "city",
    code: "P2",
    title: "Жизнь города",
    items: [
      {
        id: "city-1",
        code: "P2-00001",
        title: "Посещение магазина NPC",
        status: "done",
        priority: "low",
        tags: ["npc", "магазин"],
        prerequisites: ["mechanics-1"],
      },
      {
        id: "city-2",
        code: "P2-00002",
        title: "Причины пропуска работы",
        status: "discussion",
        priority: "normal",
        tags: ["npcwork"],
        prerequisites: ["mechanics-2"],
      },
    ],
  },
];

const nextItemNumber = (section: TaskSection) => section.items.reduce((highest, item) => {
  const value = Number(item.code.match(/-(\d+)$/)?.[1] ?? 0);
  return Number.isFinite(value) ? Math.max(highest, value) : highest;
}, 0) + 1;

const stableId = (prefix: string, existing: Set<string>) => {
  let id = globalThis.crypto?.randomUUID?.() ?? `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  while (existing.has(id)) id = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return id;
};

function Preview() {
  const [sections, setSections] = useState(initialSections);
  const [revision, setRevision] = useState("1");

  const bump = () => setRevision((value) => String(Number(value) + 1));
  const saveItem = async (
    sectionId: string,
    item: TaskItem,
    _original: TaskItem | null,
    _expectedRevision: string,
  ) => {
    setSections((current) => {
      const sectionIndex = current.findIndex((section) => section.id === sectionId);
      if (sectionIndex < 0) return current;
      const section = current[sectionIndex];
      const existing = section.items.find((value) => value.id === item.id);
      if (existing) {
        return current.map((value) => value.id !== sectionId ? value : {
          ...value,
          items: value.items.map((candidate) => candidate.id === item.id
            ? { ...candidate, ...item, id: candidate.id, code: item.code || candidate.code }
            : candidate),
        });
      }
      const existingIds = new Set(current.flatMap((value) => value.items.map((candidate) => candidate.id)));
      const code = item.code || `${section.code ?? `P${sectionIndex + 1}`}-${String(nextItemNumber(section)).padStart(5, "0")}`;
      const created = { ...item, id: stableId(section.id, existingIds), code };
      return current.map((value, index) => index !== sectionIndex ? value : {
        ...value,
        items: [...value.items, created],
      });
    });
    bump();
  };
  const moveItem = async (
    fromSectionId: string,
    toSectionId: string,
    item: TaskItem,
    _expectedRevision: string,
  ) => {
    setSections((current) => {
      const source = current.find((section) => section.id === fromSectionId)?.items.find((value) => value.id === item.id);
      const targetIndex = current.findIndex((section) => section.id === toSectionId);
      const target = targetIndex >= 0 ? current[targetIndex] : undefined;
      const movedItem = source
        ? {
          ...source,
          ...item,
          id: source.id,
          code: target
            ? `${target.code ?? `P${targetIndex + 1}`}-${String(nextItemNumber(target)).padStart(5, "0")}`
            : item.code || source.code,
          prerequisites: item.prerequisites ?? source.prerequisites,
        }
        : item;
      return current.map((section) => {
        if (section.id === fromSectionId) {
          return {
            ...section,
            items: section.items.filter((value) => value.id !== item.id),
          };
        }
        if (
          section.id === toSectionId &&
          !section.items.some((value) => value.id === movedItem.id)
        ) {
          return { ...section, items: [...section.items, movedItem] };
        }
        return section;
      });
    });
    bump();
  };
  const addSection = async (title: string, _expectedRevision: string) => {
    setSections((current) => {
      const existingIds = new Set(current.map((section) => section.id));
      const existingCodes = new Set(current.map((section, index) => section.code ?? `P${index + 1}`));
      let number = current.length + 1;
      while (existingCodes.has(`P${number}`)) number += 1;
      return [...current, {
        id: stableId("section", existingIds),
        code: `P${number}`,
        title,
        items: [],
      }];
    });
    bump();
  };
  const deleteSection = async (section: TaskSection, _expectedRevision: string) => {
    setSections((current) =>
      current.filter((value) => value.id !== section.id)
    );
    bump();
  };
  const deleteItem = async (section: TaskSection, item: TaskItem, _expectedRevision: string) => {
    setSections((current) =>
      current.map((value) =>
        value.id === section.id
          ? {
            ...value,
            items: value.items.filter((candidate) => candidate.id !== item.id),
          }
          : value
      )
    );
    bump();
  };

  return (
    <div className="app">
      <header className="top">
        <img src={icon} alt="" />
        <strong>Selarite</strong>
        <span>/</span>
        Rockcastle
      </header>
      <div className="workspace">
        <aside>
          <div className="folder">
            <ChevronDown size={14} />
            <FolderOpen size={17} /> Rockcastle
          </div>
          <div className="nav-children">
            <button type="button" className="selected">
              <ListChecks size={15} /> Системы NPC
            </button>
            <button type="button">
              <ListChecks size={15} /> Экономика города
            </button>
            <button type="button">
              <FileText size={15} /> AI Research.md
            </button>
            <button type="button">
              <FileText size={15} /> Dev.md
            </button>
          </div>
        </aside>
        <main className="task-preview-main">
          <TaskDocumentDashboard
            locale="ru"
            revision={revision}
            sections={sections}
            onSaveItem={saveItem}
            onMoveItem={moveItem}
            onAddSection={addSection}
            onDeleteSection={deleteSection}
            onDeleteItem={deleteItem}
          />
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <Theme theme={neutralTheme} mode="light">
    <Preview />
  </Theme>,
);
