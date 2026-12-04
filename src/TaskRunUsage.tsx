import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TaskItem, TaskRun } from "./TaskDashboard";

export type TaskRunLocale = "en" | "ru";
const tokenFields = ["inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens", "reasoningOutputTokens"] as const;
type TokenField = (typeof tokenFields)[number];
type ReportedTokens = { value: number; count: number };

export type TaskRunTotals = {
  durationSeconds: number;
  totalTokens: number;
  durationReportedItems: number;
  tokenReportedItems: number;
  durationReportedRuns: number;
  tokenReportedRuns: number;
  totalItems: number;
  totalRuns: number;
  breakdown: Record<TokenField, ReportedTokens>;
  pairedInput: number;
  pairedCacheReads: number;
  pairedRuns: number;
};

const runsOf = (item: Pick<TaskItem, "runs">): TaskRun[] =>
  Array.isArray(item.runs)
    ? item.runs.filter((run): run is TaskRun => Boolean(run && typeof run === "object" && run.runId))
    : [];

const isTokenCount = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function totalForRun(run: TaskRun): number | undefined {
  if (isTokenCount(run.totalTokens)) return run.totalTokens;
  if (isTokenCount(run.inputTokens) && isTokenCount(run.outputTokens)) {
    return run.inputTokens + run.outputTokens;
  }
}

export const getTaskRunTotals = (items: TaskItem[]): TaskRunTotals => {
  const totals: TaskRunTotals = {
    durationSeconds: 0,
    totalTokens: 0,
    durationReportedItems: 0,
    tokenReportedItems: 0,
    durationReportedRuns: 0,
    tokenReportedRuns: 0,
    totalItems: items.length,
    totalRuns: 0,
    breakdown: {
      inputTokens: { value: 0, count: 0 },
      cachedInputTokens: { value: 0, count: 0 },
      cacheWriteInputTokens: { value: 0, count: 0 },
      outputTokens: { value: 0, count: 0 },
      reasoningOutputTokens: { value: 0, count: 0 },
    },
    pairedInput: 0,
    pairedCacheReads: 0,
    pairedRuns: 0,
  };

  for (const item of items) {
    const runs = runsOf(item);
    totals.totalRuns += runs.length;
    let reportedDurations = 0;
    let reportedTotals = 0;
    for (const run of runs) {
      if (isTokenCount(run.durationSeconds)) {
        totals.durationSeconds += run.durationSeconds;
        reportedDurations += 1;
      }
      const total = totalForRun(run);
      if (total !== undefined) {
        totals.totalTokens += total;
        reportedTotals += 1;
      }
      for (const field of tokenFields) {
        const value = run[field];
        if (!isTokenCount(value)) continue;
        totals.breakdown[field].value += value;
        totals.breakdown[field].count += 1;
      }
      const { inputTokens, cachedInputTokens } = run;
      if (isTokenCount(inputTokens) && isTokenCount(cachedInputTokens) && cachedInputTokens <= inputTokens) {
        totals.pairedInput += inputTokens;
        totals.pairedCacheReads += cachedInputTokens;
        totals.pairedRuns += 1;
      }
    }
    totals.durationReportedRuns += reportedDurations;
    totals.tokenReportedRuns += reportedTotals;
    if (runs.length && reportedDurations === runs.length) totals.durationReportedItems += 1;
    if (runs.length && reportedTotals === runs.length) totals.tokenReportedItems += 1;
  }
  return totals;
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
const localeName = (locale: TaskRunLocale) => locale === "ru" ? "ru-RU" : "en-US";
const modelCount = (count: number, locale: TaskRunLocale) => locale === "en" ? `${count} models` : `${count} ${new Intl.PluralRules("ru").select(count) === "one" ? "модель" : new Intl.PluralRules("ru").select(count) === "few" ? "модели" : "моделей"}`;

const labels = {
  en: {
    runs: "Agent runs", totals: "Totals", time: "Time", tokens: "Tokens", uncached: "Uncached input",
    hit: "Cache hit", inputTokens: "Input", cachedInputTokens: "Cache read",
    cacheWriteInputTokens: "Cache write", outputTokens: "Output", reasoningOutputTokens: "Reasoning",
    coverage: (metric: string, runs: number, totalRuns: number) => `${metric} reported for ${runs}/${totalRuns} runs`,
    itemCoverage: (metric: string, items: number, totalItems: number, runs: number, totalRuns: number) =>
      `${metric} reported for ${items}/${totalItems} items, ${runs}/${totalRuns} runs`,
  },
  ru: {
    runs: "Запуски агента", totals: "Итого", time: "Время", tokens: "Токены", uncached: "Вход без кэша",
    hit: "Попадание в кэш", inputTokens: "Вход", cachedInputTokens: "Чтение кэша",
    cacheWriteInputTokens: "Запись кэша", outputTokens: "Выход", reasoningOutputTokens: "Рассуждение",
    coverage: (metric: string, runs: number, totalRuns: number) => `${metric} указано для ${runs}/${totalRuns} запусков`,
    itemCoverage: (metric: string, items: number, totalItems: number, runs: number, totalRuns: number) =>
      `${metric} указано для пунктов ${items}/${totalItems}, запусков ${runs}/${totalRuns}`,
  },
} as const;

export function TaskRunUsage({ items, locale, className = "" }: { items: TaskItem[]; locale: TaskRunLocale; className?: string }) {
  const total = getTaskRunTotals(items);
  if (!total.totalRuns || (!total.durationReportedRuns && !total.tokenReportedRuns)) return null;
  const text = labels[locale];
  const durationPartial = total.durationReportedItems < total.totalItems || total.durationReportedRuns < total.totalRuns;
  const tokensPartial = total.tokenReportedItems < total.totalItems || total.tokenReportedRuns < total.totalRuns;
  const durationCoverage = durationPartial
    ? text.itemCoverage(text.time, total.durationReportedItems, total.totalItems, total.durationReportedRuns, total.totalRuns)
    : undefined;
  const tokenCoverage = tokensPartial
    ? text.itemCoverage(text.tokens, total.tokenReportedItems, total.totalItems, total.tokenReportedRuns, total.totalRuns)
    : undefined;
  return <span className={`task-run-totals ${className}`} aria-label={text.runs}>
    {total.durationReportedRuns > 0 && <span title={durationCoverage} aria-label={durationCoverage}>
      {formatDuration(total.durationSeconds, locale)}{durationPartial && "*"}
    </span>}
    {total.tokenReportedRuns > 0 && <span title={tokenCoverage} aria-label={tokenCoverage}>
      {formatTokens(total.totalTokens, locale)}{tokensPartial && "*"}
    </span>}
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
  const exact = new Intl.NumberFormat(localeName(locale));
  const percent = new Intl.NumberFormat(localeName(locale), { style: "percent" });
  const stat = (label: string, value: string, count: number) => {
    if (!count) return null;
    const partial = count < total.totalRuns;
    return <div key={label} title={partial ? text.coverage(label, count, total.totalRuns) : undefined}>
      <dt>{label}</dt>
      <dd>{value}{partial && "*"}</dd>
    </div>;
  };
  const hasTotals = total.tokenReportedRuns > 0
    || tokenFields.some((field) => total.breakdown[field].count > 0);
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
          {hasTotals && <div className="task-run-row task-run-popover-total">
            <strong>{text.totals}</strong>
            <dl className="task-run-stat-grid">
              {stat(text.tokens, exact.format(total.totalTokens), total.tokenReportedRuns)}
              {tokenFields.map((field) => {
                const { value, count } = total.breakdown[field];
                return stat(text[field], exact.format(value), count);
              })}
              {stat(text.uncached, exact.format(total.pairedInput - total.pairedCacheReads), total.pairedRuns)}
              {total.pairedInput > 0 && stat(text.hit, percent.format(total.pairedCacheReads / total.pairedInput), total.pairedRuns)}
            </dl>
          </div>}
          {runs.map((run) => {
            const tokens = totalForRun(run);
            const metrics = [
              isTokenCount(run.durationSeconds) ? `${text.time} · ${formatDuration(run.durationSeconds, locale)}` : "",
              tokens !== undefined ? `${text.tokens} · ${exact.format(tokens)}` : "",
              ...tokenFields.map((field) => {
                const count = run[field];
                return isTokenCount(count) ? `${text[field]} · ${exact.format(count)}` : "";
              }),
            ].filter(Boolean);
            return (
              <div className="task-run-row" key={run.runId}>
                <strong>{run.model || run.runId}</strong>
                <span>{metrics.join(" / ")}</span>
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </span>
  );
}
