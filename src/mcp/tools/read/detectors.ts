import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { prisma } from "@/tools/db";
import type { McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";
import {
  DEFAULT_PLATEAU_DELTA_THRESHOLD,
  DEFAULT_PLATEAU_POINTS,
  detectScorePlateau,
  detectTrainingPlateau,
} from "@/core/detectors/plateau";
import {
  DEFAULT_RECOVERY_WINDOW_HOURS,
  findRecoveryConflicts,
} from "@/core/detectors/recovery";
import { computeAdherence } from "@/core/detectors/adherence";
import {
  DEFAULT_MIN_CORRELATION_POINTS,
  correlateWellnessLoad,
} from "@/core/detectors/wellnessLoad";
import { Purpose } from "@prisma/client";

/** Максимальный период одного запроса, дней: агент не должен вытягивать всю историю. */
const MAX_PERIOD_DAYS = 366;

const DEFAULT_PLATEAU_LIMIT = 40;
const DEFAULT_CONFLICT_DAYS = 90;
const DEFAULT_ADHERENCE_DAYS = 90;
const DEFAULT_WELLNESS_DAYS = 180;

const isoDate = z
  .string()
  .datetime({ offset: true })
  .describe("Дата в ISO 8601, например 2026-10-01T00:00:00Z");

const periodShape = {
  from: isoDate.optional().describe("Начало периода (включительно)"),
  to: isoDate.optional().describe("Конец периода (включительно)"),
};

const plateauShape = {
  ...periodShape,
  actionId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Упражнение: анализ по истории TrainingExerciseScore. Если не указан — анализ по like-for-like дельте тренировок.",
    ),
  purpose: z
    .nativeEnum(Purpose)
    .optional()
    .describe("Цель упражнения (только вместе с actionId)"),
  limit: z
    .number()
    .int()
    .min(2)
    .max(200)
    .default(DEFAULT_PLATEAU_LIMIT)
    .describe("Сколько последних точек истории брать"),
  plateauPoints: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(DEFAULT_PLATEAU_POINTS)
    .describe("Сколько последних переходов без роста считать плато"),
  deltaThreshold: z
    .number()
    .min(0)
    .max(100)
    .default(DEFAULT_PLATEAU_DELTA_THRESHOLD)
    .describe(
      "Порог дельты в процентах: прирост меньше порога ростом не считается",
    ),
};

const plateauInput = z.object(plateauShape);

const recoveryShape = {
  ...periodShape,
  windowHours: z
    .number()
    .min(1)
    .max(720)
    .default(DEFAULT_RECOVERY_WINDOW_HOURS)
    .describe("Окно восстановления в часах"),
};

const recoveryInput = z.object(recoveryShape);

const adherenceShape = {
  ...periodShape,
  now: isoDate
    .optional()
    .describe(
      "Момент «сейчас» для расчёта статусов; по умолчанию текущее время",
    ),
};

const adherenceInput = z.object(adherenceShape);

const wellnessShape = {
  ...periodShape,
  minPoints: z
    .number()
    .int()
    .min(2)
    .max(500)
    .default(DEFAULT_MIN_CORRELATION_POINTS)
    .describe("Минимум пар для расчёта корреляции"),
};

const wellnessInput = z.object(wellnessShape);

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Период по умолчанию: последние `days` суток до текущего момента.
 * Возвращает ошибку, если период не задан явно и не помещается в лимит.
 */
function resolvePeriod(
  raw: { from?: string; to?: string },
  defaultDays: number,
): { from: Date; to: Date } | { error: string } {
  const now = new Date();

  const to = raw.to ? parseDate(raw.to) : now;
  if (!to) return { error: "Не удалось разобрать дату `to` — нужен ISO 8601." };

  const from = raw.from
    ? parseDate(raw.from)
    : new Date(to.getTime() - defaultDays * 24 * 60 * 60 * 1000);
  if (!from) {
    return { error: "Не удалось разобрать дату `from` — нужен ISO 8601." };
  }

  if (from.getTime() > to.getTime()) {
    return { error: "Начало периода `from` позже конца `to`." };
  }

  const days = (to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000);
  if (days > MAX_PERIOD_DAYS) {
    return {
      error:
        `Период ${Math.round(
          days,
        )} дн. больше лимита ${MAX_PERIOD_DAYS} дн. — сузь ` +
        "период, иначе запрос вытянет всю историю.",
    };
  }

  return { from, to };
}

/**
 * Детекторы этапа 2: плато и регресс, конфликты восстановления, приверженность
 * плану и связь самочувствия с нагрузкой. Только чтение, БД не меняют.
 */
export function registerDetectorTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "detect_plateau",
    {
      title: "Плато и регресс",
      description:
        "Ищет плато и регресс. С actionId — по истории score упражнения (TrainingExerciseScore); " +
        "без actionId — по like-for-like дельте выполненной сложности между тренировками с одинаковой подписью мышц. " +
        "Вердикт: growth, plateau, regression или insufficient_data.",
      inputSchema: plateauShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw) => {
      const parsed = plateauInput.safeParse(raw);
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }
      const input = parsed.data;

      const period = resolvePeriod(input, 180);
      if ("error" in period) return errorResult(period.error);

      if (input.purpose && !input.actionId) {
        return errorResult(
          "Параметр `purpose` имеет смысл только вместе с `actionId`.",
        );
      }

      const options = {
        plateauPoints: input.plateauPoints,
        deltaThreshold: input.deltaThreshold,
      };

      if (input.actionId) {
        const scores = await prisma.trainingExerciseScore.findMany({
          where: {
            userId: ctx.userId,
            actionId: input.actionId,
            ...(input.purpose ? { purpose: input.purpose } : {}),
            createdAt: { gte: period.from, lte: period.to },
          },
          orderBy: { createdAt: "desc" },
          take: input.limit,
          select: { id: true, createdAt: true, score: true },
        });

        return jsonResult({
          source: "exercise_score",
          actionId: input.actionId,
          purpose: input.purpose ?? null,
          period: { from: period.from, to: period.to },
          ...detectScorePlateau(scores, options),
        });
      }

      const trainings = await prisma.training.findMany({
        where: {
          userId: ctx.userId,
          muscleSignature: { not: null },
          plannedTo: { gte: period.from, lte: period.to },
        },
        orderBy: { plannedTo: "desc" },
        take: input.limit,
        select: {
          id: true,
          plannedTo: true,
          completedAt: true,
          difficultyScore: true,
          executedDifficultyScore: true,
          muscleSignature: true,
        },
      });

      return jsonResult({
        source: "like_for_like",
        period: { from: period.from, to: period.to },
        trainings: trainings.length,
        signatures: detectTrainingPlateau(trainings, options),
      });
    },
  );

  server.registerTool(
    "detect_recovery_conflicts",
    {
      title: "Конфликты восстановления",
      description:
        "Находит тренировки, которые нагрузили группу мышц раньше, чем через окно восстановления " +
        "(по умолчанию 72 часа) после предыдущей тренировки на ту же группу. Часы округляются вниз: " +
        "ровно 72 часа конфликтом не считаются.",
      inputSchema: recoveryShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw) => {
      const parsed = recoveryInput.safeParse(raw);
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }
      const input = parsed.data;

      const period = resolvePeriod(input, DEFAULT_CONFLICT_DAYS);
      if ("error" in period) return errorResult(period.error);

      const trainings = await prisma.training.findMany({
        where: {
          userId: ctx.userId,
          plannedTo: { gte: period.from, lte: period.to },
        },
        orderBy: { plannedTo: "asc" },
        select: { id: true, plannedTo: true },
      });

      if (trainings.length < 2) {
        return jsonResult({
          period: { from: period.from, to: period.to },
          windowHours: input.windowHours,
          trainings: trainings.length,
          conflicts: [],
          muscleGroups: {},
        });
      }

      const loads = await prisma.trainingMuscleLoad.findMany({
        where: {
          userId: ctx.userId,
          trainingId: { in: trainings.map((training) => training.id) },
        },
        select: { trainingId: true, muscleGroupId: true },
      });

      const conflicts = findRecoveryConflicts(trainings, loads, {
        windowHours: input.windowHours,
      });

      const groupIds = Array.from(
        new Set(conflicts.map((conflict) => conflict.muscleGroupId)),
      );
      const groups = groupIds.length
        ? await prisma.muscleGroup.findMany({
            where: { id: { in: groupIds } },
            select: { id: true, title: true },
          })
        : [];

      const plannedToById = new Map(
        trainings.map((training) => [training.id, training.plannedTo]),
      );

      return jsonResult({
        period: { from: period.from, to: period.to },
        windowHours: input.windowHours,
        trainings: trainings.length,
        conflicts: conflicts.map((conflict) => ({
          ...conflict,
          trainingPlannedTo: plannedToById.get(conflict.trainingId) ?? null,
          previousTrainingPlannedTo:
            plannedToById.get(conflict.previousTrainingId) ?? null,
        })),
        muscleGroups: Object.fromEntries(
          groups.map((group) => [group.id, group.title]),
        ),
      });
    },
  );

  server.registerTool(
    "detect_adherence",
    {
      title: "Приверженность плану",
      description:
        "План / выполнено / пропущено / в процессе по статусам тренировок за период. " +
        "adherenceRate — доля выполненных среди тех, чей исход уже известен (выполнено + пропущено).",
      inputSchema: adherenceShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw) => {
      const parsed = adherenceInput.safeParse(raw);
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }
      const input = parsed.data;

      const period = resolvePeriod(input, DEFAULT_ADHERENCE_DAYS);
      if ("error" in period) return errorResult(period.error);

      const now = input.now ? parseDate(input.now) : new Date();
      if (!now) {
        return errorResult("Не удалось разобрать дату `now` — нужен ISO 8601.");
      }

      const trainings = await prisma.training.findMany({
        where: {
          userId: ctx.userId,
          plannedTo: { gte: period.from, lte: period.to },
        },
        orderBy: { plannedTo: "asc" },
        select: {
          id: true,
          plannedTo: true,
          startedAt: true,
          completedAt: true,
        },
      });

      return jsonResult({
        period: { from: period.from, to: period.to },
        now,
        ...computeAdherence(trainings, now),
      });
    },
  );

  server.registerTool(
    "correlate_wellness_load",
    {
      title: "Самочувствие и нагрузка",
      description:
        "Корреляция Пирсона между самочувствием (burnoutScore, sleep, stressPresent из Checkup) и фактической " +
        "сложностью тренировки (executedDifficultyScore). stressPresent — переключатель «стресс есть», " +
        "на оси корреляции он стоит в 0/1. При нехватке точек возвращается явный отказ " +
        "с числом недостающих, а не «слабая связь». Корреляция не означает причинность.",
      inputSchema: wellnessShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw) => {
      const parsed = wellnessInput.safeParse(raw);
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }
      const input = parsed.data;

      const period = resolvePeriod(input, DEFAULT_WELLNESS_DAYS);
      if ("error" in period) return errorResult(period.error);

      const trainings = await prisma.training.findMany({
        where: {
          userId: ctx.userId,
          plannedTo: { gte: period.from, lte: period.to },
          Checkup: { isNot: null },
        },
        orderBy: { plannedTo: "asc" },
        select: {
          id: true,
          executedDifficultyScore: true,
          Checkup: {
            select: {
              trainingId: true,
              sleep: true,
              stressPresent: true,
              burnoutScore: true,
            },
          },
        },
      });

      const samples = trainings
        .filter((training) => training.Checkup !== null)
        .map((training) => ({
          training: {
            id: training.id,
            executedDifficultyScore: training.executedDifficultyScore,
          },
          checkup: training.Checkup!,
        }));

      return jsonResult({
        period: { from: period.from, to: period.to },
        ...correlateWellnessLoad(samples, { minPoints: input.minPoints }),
      });
    },
  );
}
