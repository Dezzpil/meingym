import type {
  PlanSlotStatus,
  PlanStatus,
  PlanTargetKind,
} from "@prisma/client";
import type { PlanReviewTarget, PlanSlotState } from "@/core/planReview";
import type { PlanSignalSeverity } from "@/core/planSignals";

/**
 * Презентационный слой страницы плана: подписи, цвета и форматирование.
 * Модуль чистый и без серверных зависимостей — его используют и серверные,
 * и клиентские компоненты.
 */

export type TargetStatus = PlanReviewTarget["status"];

export const PLAN_STATUS_LABEL: Record<PlanStatus, string> = {
  DRAFT: "Черновик",
  ACTIVE: "Активен",
  ARCHIVED: "Архив",
};

export const PLAN_STATUS_BADGE: Record<PlanStatus, string> = {
  DRAFT: "text-bg-secondary",
  ACTIVE: "text-bg-success",
  ARCHIVED: "text-bg-light",
};

export const SLOT_STATE_LABEL: Record<PlanSlotState, string> = {
  done: "Выполнено",
  active: "В процессе",
  planned: "Запланировано",
  missed: "Не выполнено",
  skipped: "Пропущено",
};

export const SLOT_STATE_BADGE: Record<PlanSlotState, string> = {
  done: "text-bg-success",
  active: "text-bg-primary",
  planned: "text-bg-light",
  missed: "text-bg-warning",
  skipped: "text-bg-secondary",
};

export const TARGET_STATUS_LABEL: Record<TargetStatus, string> = {
  achieved: "Достигнут",
  on_track: "По графику",
  ahead: "Обгоняем",
  behind: "Отстаём",
  no_data: "Нет данных",
};

export const TARGET_STATUS_BADGE: Record<TargetStatus, string> = {
  achieved: "text-bg-success",
  ahead: "text-bg-success",
  on_track: "text-bg-secondary",
  behind: "text-bg-warning",
  no_data: "text-bg-light",
};

export const TARGET_KIND_LABEL: Record<PlanTargetKind, string> = {
  EXERCISE_RESULT: "Результат в упражнении",
  EXERCISE_SCORE: "Сложность упражнения",
  BODY_WEIGHT: "Вес тела",
  ADHERENCE: "Регулярность",
  MUSCLE_LOAD: "Нагрузка на группу мышц",
  RECORD: "Рекорд",
  TRAINING_COUNT: "Количество тренировок",
};

export const SIGNAL_SEVERITY_LABEL: Record<PlanSignalSeverity, string> = {
  info: "К сведению",
  warn: "Внимание",
  critical: "Критично",
};

/** Дни недели ISO (1 = понедельник) в том же виде, что и в списке тренировок. */
const WEEKDAY_NAMES = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** Порядок дней не сохраняем: он задан пользователем при создании плана. */
export function formatWeekdays(days: number[]): string {
  return days
    .filter((day) => Number.isInteger(day) && day >= 1 && day <= 7)
    .map((day) => WEEKDAY_NAMES[day - 1])
    .join(", ");
}

export function formatValue(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatWithUnit(value: number, unit: string): string {
  const text = formatValue(value);
  return unit ? `${text} ${unit}` : text;
}

export function formatPercent(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

/** Дата в UTC — детерминирована на сервере и клиенте, без расхождения гидратации. */
export function formatUtcDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/***** Шкала прогресса цели *****/

export const METER_CELLS = 10;

export type TargetMeter = {
  /** Сколько ячеек закрашено фактом (0..METER_CELLS). */
  filled: number;
  /** Ячейка, на которую приходится ожидание текущей недели (1..METER_CELLS). */
  expected: number;
};

function clampCells(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Шкала показывает долю пути от старта к цели: закраска — факт, отметка —
 * линейное ожидание на текущую неделю. Ячейки вместо сплошной полосы, потому
 * что ширину полосы пришлось бы задавать inline-стилем.
 */
export function buildTargetMeter(
  target: PlanReviewTarget,
  durationWeeks: number,
): TargetMeter {
  const ratio =
    durationWeeks > 0 ? clampCells(target.weekIndex / durationWeeks, 0, 1) : 1;
  const expected = clampCells(
    Math.round(ratio * METER_CELLS),
    1,
    METER_CELLS,
  );

  const filled =
    target.status === "achieved"
      ? METER_CELLS
      : target.progress === null
        ? 0
        : clampCells(Math.round(target.progress * METER_CELLS), 0, METER_CELLS);

  return { filled, expected };
}

/***** Изменения опций прогрессии *****/

export const OPTS_FIELD_LABELS: Record<string, string> = {
  equipmentStep: "Шаг оборудования",
  strengthWorkingSetsCount: "Рабочих подходов (сила)",
  strengthPrepareSetsCount: "Подготовительных подходов (сила)",
  strengthWeightDelta: "Прибавка веса (сила)",
  strengthRepThreshold: "Порог повторений (сила)",
  massSetsCount: "Подходов (масса)",
  massAddDropSet: "Дроп-сет (масса)",
  massBigCountCoef: "Коэффициент повторений (масса)",
  massWeightDelta: "Прибавка веса (масса)",
  lossCountStep: "Шаг повторений (снижение)",
  lossCountMax: "Максимум повторений (снижение)",
  lossWeightDelta: "Прибавка веса (снижение)",
  lossMaxSets: "Максимум подходов (снижение)",
  resetMultiplier: "Множитель сброса",
  durationSetsCount: "Подходов (длительность)",
  durationStepSec: "Шаг секунд (длительность)",
  durationMaxSec: "Максимум секунд (длительность)",
  durationParamStep: "Шаг параметра (длительность)",
  durationMaxSets: "Максимум подходов (длительность)",
};

export type OptsDiffRow = {
  field: string;
  label: string;
  before: string;
  after: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function formatOptsValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "да" : "нет";
  if (typeof value === "number") return formatValue(value);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Только те поля, которые план действительно перезаписал при активации. */
export function diffOpts(before: unknown, after: unknown): OptsDiffRow[] {
  const beforeRecord = asRecord(before);
  const afterRecord = asRecord(after);
  const fields = new Set([
    ...Object.keys(beforeRecord),
    ...Object.keys(afterRecord),
  ]);

  return Array.from(fields)
    .filter(
      (field) =>
        JSON.stringify(beforeRecord[field]) !==
        JSON.stringify(afterRecord[field]),
    )
    .map((field) => ({
      field,
      label: OPTS_FIELD_LABELS[field] ?? field,
      before: formatOptsValue(beforeRecord[field]),
      after: formatOptsValue(afterRecord[field]),
    }));
}

/** Можно ли менять слот: у архивного плана расписание заморожено. */
export function isSlotEditable(status: PlanSlotStatus): boolean {
  return status === "PLANNED" || status === "MATERIALIZED";
}
