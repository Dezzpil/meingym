import moment from "moment";
import type { Training } from "@prisma/client";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import {
  hasDataBearingExecution,
  type ExecutionState,
} from "@/core/approachGroups";

/**
 * Общие проверки записи. Всё чистое: на вход — уже загруженные строки, на
 * выход — результат, который инструмент превращает в `errorResult`.
 * Бизнес-логику не дублируем: критерий «есть данные» берём из
 * `src/core/approachGroups.ts`.
 */

export type GuardResult = { ok: true } | { ok: false; error: string };

export const WRITE_SCOPE_ERROR =
  "Токен не даёт права на запись: нужен scope write";

export function requireWriteScope(ctx: McpAuthContext): GuardResult {
  return hasScope(ctx, "write")
    ? { ok: true }
    : { ok: false, error: WRITE_SCOPE_ERROR };
}

export type TrainingEditState = Pick<Training, "startedAt" | "completedAt">;

/** Менять и удалять можно только тренировку, которую ещё не начали. */
export function checkTrainingEditable(
  training: TrainingEditState,
): GuardResult {
  if (training.completedAt) {
    return { ok: false, error: "Тренировка уже завершена — изменения невозможны" };
  }
  if (training.startedAt) {
    return { ok: false, error: "Тренировка уже начата — изменения невозможны" };
  }
  return { ok: true };
}

/**
 * Для правки подходов `startedAt == null` недостаточно: заготовки подходов
 * создаются при отрисовке страницы выполнения, а мобильная синхронизация может
 * прислать выполненные подходы без `startedAt`. Смотрим на данные.
 */
export function checkApproachesEditable(
  executions: ExecutionState[],
): GuardResult {
  if (hasDataBearingExecution(executions)) {
    return {
      ok: false,
      error: "По упражнению уже есть подходы с данными — план не меняется",
    };
  }
  return { ok: true };
}

/** Как в `handleTrainingUpdate`: перенести можно только на будущую дату. */
export function checkPlannedToNotPast(
  plannedTo: Date,
  now: Date = new Date(),
): GuardResult {
  if (moment(plannedTo).diff(moment(now), "days") < 0) {
    return {
      ok: false,
      error: "Можно перенести тренировку только на будущую дату",
    };
  }
  return { ok: true };
}

/** Как в `handleAddExercise`: одно движение в тренировке встречается один раз. */
export function checkDuplicateExercise(
  actionIds: number[],
  actionId: number,
): GuardResult {
  if (actionIds.includes(actionId)) {
    return { ok: false, error: "Движение уже присутствует в тренировке" };
  }
  return { ok: true };
}

/**
 * Лимит сложности — предупреждение, а не блок: жёсткий порог без настройки
 * мешал бы планировать силовые блоки. Значение можно переопределить
 * переменной окружения MCP_TRAINING_DIFFICULTY_LIMIT.
 */
export const DEFAULT_DIFFICULTY_LIMIT = 100;

export function resolveDifficultyLimit(): number {
  const raw = Number(process.env.MCP_TRAINING_DIFFICULTY_LIMIT);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DIFFICULTY_LIMIT;
}

export function checkDifficultyLimit(
  difficultyScore: number,
  limit: number = resolveDifficultyLimit(),
): { warning: string | null } {
  if (difficultyScore <= limit) return { warning: null };
  return {
    warning: `Сложность тренировки ${difficultyScore} превышает рекомендуемый предел ${limit} — проверь объём`,
  };
}
