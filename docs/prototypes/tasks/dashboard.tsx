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
        id: "P0-01",
        title: "Реализовать диалоги NPC",
        status: "done",
        tags: ["диалоги", "npc"],
        prerequisites: [],
      },
      {
        id: "P0-02",
        title: "Реализовать работу NPC",
        status: "active",
        tags: ["npc", "npcwork"],
        prerequisites: [],
      },
    ],
  },
  {
    id: "city",
    title: "Жизнь города",
    items: [
      {
        id: "P1-01",
        title: "Посещение магазина NPC",
        status: "done",
        tags: ["npc", "магазин"],
        prerequisites: ["P0-01"],
      },
      {
        id: "P1-02",
        title: "Причины пропуска работы",
        status: "discussion",
        tags: ["npcwork"],
        prerequisites: ["P0-02"],
      },
    ],
  },
];

function Preview() {
  const [sections, setSections] = useState(initialSections);
  const [revision, setRevision] = useState("1");

  const bump = () => setRevision((value) => String(Number(value) + 1));
  const saveItem = async (sectionId: string, item: TaskItem) => {
    setSections((current) =>
      current.map((section) => {
        if (section.id !== sectionId) return section;
        const exists = section.items.some((value) => value.id === item.id);
        return {
          ...section,
          items: exists
            ? section.items.map((value) => value.id === item.id ? item : value)
            : [...section.items, {
              ...item,
              id: `${section.id}-${section.items.length + 1}`,
            }],
        };
      })
    );
    bump();
  };
  const moveItem = async (
    fromSectionId: string,
    toSectionId: string,
    item: TaskItem,
  ) => {
    setSections((current) =>
      current.map((section) => {
        if (section.id === fromSectionId) {
          return {
            ...section,
            items: section.items.filter((value) => value.id !== item.id),
          };
        }
        if (
          section.id === toSectionId &&
          !section.items.some((value) => value.id === item.id)
        ) {
          return { ...section, items: [...section.items, item] };
        }
        return section;
      })
    );
    bump();
  };
  const addSection = async (title: string) => {
    setSections((current) => [
      ...current,
      { id: `section-${current.length + 1}`, title, items: [] },
    ]);
    bump();
  };
  const deleteSection = async (section: TaskSection) => {
    setSections((current) =>
      current.filter((value) => value.id !== section.id)
    );
    bump();
  };
  const deleteItem = async (section: TaskSection, item: TaskItem) => {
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
