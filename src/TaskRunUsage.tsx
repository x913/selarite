import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TaskItem, TaskRun } from "./TaskDashboard";

export type TaskRunLocale = "en" | "ru";
export type TaskRunTotals = {
  durationSeconds: number;
  totalTokens: number;
  durationReportedItems: number;
  tokenReportedItems: number;
  durationReportedRuns: number;
  tokenReportedRuns: number;
  totalItems: number;
  totalRuns: number;
};

const runsOf = (item: Pick<TaskItem, "runs">): TaskRun[] =>
  Array.isArray(item.runs)
    ? item.runs.filter((run): run is TaskRun => Boolean(run && typeof run === "object" && run.runId))
    : [];

export const getTaskRunTotals = (items: TaskItem[]): TaskRunTotals => {
  let durationSeconds = 0;
  let totalTokens = 0;
  let durationReportedItems = 0;
  let tokenReportedItems = 0;
  let durationReportedRuns = 0;
  let tokenReportedRuns = 0;
  let totalRuns = 0;

  for (const item of items) {
    const runs = runsOf(item);
    totalRuns += runs.length;
    let itemHasDuration = runs.length > 0;
    let itemHasTokens = runs.length > 0;
    for (const run of runs) {
      if (Number.isFinite(run.durationSeconds)) { durationSeconds += run.durationSeconds as number; durationReportedRuns += 1; }
      else itemHasDuration = false;
      if (Number.isFinite(run.totalTokens)) { totalTokens += run.totalTokens as number; tokenReportedRuns += 1; }
      else itemHasTokens = false;
    }
    if (itemHasDuration) durationReportedItems += 1;
    if (itemHasTokens) tokenReportedItems += 1;
  }
  return { durationSeconds, totalTokens, durationReportedItems, tokenReportedItems, durationReportedRuns, tokenReportedRuns, totalItems: items.length, totalRuns };
};

const formatDuration = (seconds: number, locale: TaskRunLocale) => {
  if (seconds === 0) return locale === "ru" ? "0 с" : "0s";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = Math.round(seconds % 60);
  if (hours) return `${hours}${locale === "ru" ? " ч" : "h"}${minutes ? ` ${minutes}${locale === "ru" ? " мин" : "m"}` : ""}`;
  if (minutes) return `${minutes}${locale === "ru" ? " мин" : "m"}${remainder ? ` ${remainder}${locale === "ru" ? " с" : "s"}` : ""}`;
  return `${remainder}${locale === "ru" ? " с" : "s"}`;
};
const formatTokens = (tokens: number, locale: TaskRunLocale) => {
  const number = new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", { notation: "compact", maximumFractionDigits: 1 }).format(tokens);
  if (locale === "en") return `${number} tokens`;
  const plural = new Intl.PluralRules("ru").select(tokens);
  return `${number} токенов`;
};
const modelCount = (count: number, locale: TaskRunLocale) => locale === "en" ? `${count} models` : `${count} ${new Intl.PluralRules("ru").select(count) === "one" ? "модель" : new Intl.PluralRules("ru").select(count) === "few" ? "модели" : "моделей"}`;

const labels = {
  en: { runs: "Agent runs", coverage: (metric: string, items: number, totalItems: number, runs: number, totalRuns: number) => `${metric} reported for ${items}/${totalItems} items, ${runs}/${totalRuns} runs` },
  ru: { runs: "Запуски агента", coverage: (metric: string, items: number, totalItems: number, runs: number, totalRuns: number) => `${metric} указано для пунктов ${items}/${totalItems}, запусков ${runs}/${totalRuns}` },
} as const;

export function TaskRunUsage({ items, locale, className = "" }: { items: TaskItem[]; locale: TaskRunLocale; className?: string }) {
  const total = getTaskRunTotals(items);
  if (!total.totalRuns || (!total.durationReportedRuns && !total.tokenReportedRuns)) return null;
  const text = labels[locale];
  const durationPartial = total.durationReportedItems < total.totalItems || total.durationReportedRuns < total.totalRuns;
  const tokensPartial = total.tokenReportedItems < total.totalItems || total.tokenReportedRuns < total.totalRuns;
  return <span className={`task-run-totals ${className}`} aria-label={text.runs}>
    {total.durationReportedRuns > 0 && <span title={durationPartial ? text.coverage(locale === "ru" ? "Время" : "Time", total.durationReportedItems, total.totalItems, total.durationReportedRuns, total.totalRuns) : undefined} aria-label={durationPartial ? text.coverage(locale === "ru" ? "Время" : "Time", total.durationReportedItems, total.totalItems, total.durationReportedRuns, total.totalRuns) : undefined}>{formatDuration(total.durationSeconds, locale)}{durationPartial ? "*" : ""}</span>}
    {total.tokenReportedRuns > 0 && <span title={tokensPartial ? text.coverage(locale === "ru" ? "Токены" : "Tokens", total.tokenReportedItems, total.totalItems, total.tokenReportedRuns, total.totalRuns) : undefined} aria-label={tokensPartial ? text.coverage(locale === "ru" ? "Токены" : "Tokens", total.tokenReportedItems, total.totalItems, total.tokenReportedRuns, total.totalRuns) : undefined}>{formatTokens(total.totalTokens, locale)}{tokensPartial ? "*" : ""}</span>}
  </span>;
}

export function TaskRunDetails({ item, locale }: { item: TaskItem; locale: TaskRunLocale }) {
  const runs = runsOf(item);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const text = labels[locale];
  const total = getTaskRunTotals([item]);
  const models = [...new Set(runs.map((run) => run.model?.trim()).filter(Boolean))] as string[];
  const summary = [
    models.length === 1 ? models[0] : models.length > 1 ? modelCount(models.length, locale) : "",
    total.durationReportedRuns ? `${formatDuration(total.durationSeconds, locale)}${total.durationReportedRuns < total.totalRuns ? "*" : ""}` : "",
    total.tokenReportedRuns ? `${formatTokens(total.totalTokens, locale)}${total.tokenReportedRuns < total.totalRuns ? "*" : ""}` : "",
  ].filter(Boolean).join(" · ");
  useEffect(() => {
    if (!open) return;
    const reposition = () => { const rect = ref.current?.getBoundingClientRect(); if (rect) setPosition({ top: Math.min(rect.bottom + 4, window.innerHeight - 220), right: Math.max(8, window.innerWidth - rect.right) }); };
    const outside = (event: MouseEvent) => { const target = event.target as Node; if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); } };
    reposition(); document.addEventListener("mousedown", outside); document.addEventListener("keydown", escape); window.addEventListener("resize", reposition);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); window.removeEventListener("resize", reposition); };
  }, [open]);
  if (!runs.length) return null;
  return (
    <span className="task-run-popover-wrap" ref={ref}>
      <button
        type="button"
        className="task-run-summary"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={text.runs}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        {summary || text.runs}
      </button>
      {open && position && createPortal(
        <div
          ref={menuRef}
          className="task-run-popover"
          role="dialog"
          aria-label={text.runs}
          style={{ top: position.top, right: position.right }}
        >
          {runs.map((run) => {
            const metrics = [
              Number.isFinite(run.durationSeconds)
                ? formatDuration(run.durationSeconds as number, locale)
                : "",
              Number.isFinite(run.totalTokens)
                ? formatTokens(run.totalTokens as number, locale)
                : "",
            ].filter(Boolean).join(" · ");
            return (
              <div className="task-run-row" key={run.runId}>
                <strong>{run.model || run.runId}</strong>
                <span>{metrics}</span>
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </span>
  );
}
