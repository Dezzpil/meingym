import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/tools/db";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import { jsonResult } from "@/mcp/result";
import { dateBoundary, isoDate, parseInput } from "@/mcp/input";
import { BURNOUT_THRESHOLD, isBurnoutRisk } from "@/core/burnout";
import { shareOfFlags } from "@/core/checkup";
import {
  findTrainingAwaitingSoreness,
  findUnderLoadedMuscles,
} from "@/core/soreness";
import { DEFAULT_UNDERLOADED_WINDOW } from "@/core/detectors/underloaded";

const LIMIT_DEFAULT = 20;
const LIMIT_MAX = 100;
const WEIGHT_LIMIT_DEFAULT = 90;
const WEIGHT_LIMIT_MAX = 365;
const WINDOW_MAX = 50;

const wellnessShape = {
  trainingId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Самочувствие по одной тренировке."),
  periodId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Самочувствие по тренировкам этого периода."),
  dateFrom: isoDate
    .optional()
    .describe("Нижняя граница даты тренировки (plannedTo), ISO 8601."),
  dateTo: isoDate
    .optional()
    .describe(
      "Верхняя граница даты тренировки, ISO 8601; дата без времени включает весь день.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIMIT_MAX)
    .default(LIMIT_DEFAULT)
    .describe(
      `Сколько последних записей вернуть (1–${LIMIT_MAX}, по умолчанию ${LIMIT_DEFAULT}).`,
    ),
};

const sorenessShape = {
  windowSize: z
    .number()
    .int()
    .min(1)
    .max(WINDOW_MAX)
    .default(DEFAULT_UNDERLOADED_WINDOW)
    .describe(
      `Окно для поиска недогруженных мышц: сколько последних завершённых тренировок с оценкой крепатуры смотреть (1–${WINDOW_MAX}, по умолчанию ${DEFAULT_UNDERLOADED_WINDOW}).`,
    ),
  excludeTrainingId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Исключить эту тренировку из окна (например, текущую, по которой строится план).",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIMIT_MAX)
    .default(10)
    .describe(
      "Сколько последних оценок крепатуры вернуть (1–100, по умолчанию 10).",
    ),
};

const weightHistoryShape = {
  dateFrom: isoDate
    .optional()
    .describe("Нижняя граница даты записи веса, ISO 8601."),
  dateTo: isoDate
    .optional()
    .describe(
      "Верхняя граница даты записи веса, ISO 8601; дата без времени включает весь день.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(WEIGHT_LIMIT_MAX)
    .default(WEIGHT_LIMIT_DEFAULT)
    .describe(
      `Сколько последних записей вернуть (1–${WEIGHT_LIMIT_MAX}, по умолчанию ${WEIGHT_LIMIT_DEFAULT}).`,
    ),
};

export function registerWellnessTools(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerTool(
    "get_wellness",
    {
      title: "Самочувствие и выгорание",
      description:
        "Самочувствие пользователя по тренировкам (Checkup): сон и питание по шкале 1–5, " +
        "переключатели «предтрен принят» (preWorkoutTaken) и «стресс есть» (stressPresent) — " +
        "true/false, null значит «человек не отвечал», ответы скрининга выгорания BAT-4 (1–5), " +
        "burnoutScore — среднее четырёх ответов, " +
        "признак риска выгорания при burnoutScore ≥ 3.5 и выбор сложности тренировки " +
        "(BOOST — усложнить, NORMAL — как обычно, EASY — облегчить). " +
        "Записи отсортированы от новых к старым, вместе со сложностью тренировки, чтобы связывать " +
        "самочувствие с нагрузкой.",
      inputSchema: wellnessShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("get_wellness", z.object(wellnessShape), raw);
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const where: Prisma.CheckupWhereInput = {
        userId: ctx.userId,
        ...(args.trainingId ? { trainingId: args.trainingId } : {}),
        ...(args.periodId || args.dateFrom || args.dateTo
          ? {
              Training: {
                userId: ctx.userId,
                ...(args.periodId ? { periodId: args.periodId } : {}),
                ...(args.dateFrom || args.dateTo
                  ? {
                      plannedTo: {
                        ...(args.dateFrom
                          ? { gte: dateBoundary(args.dateFrom, "start") }
                          : {}),
                        ...(args.dateTo
                          ? { lt: dateBoundary(args.dateTo, "end") }
                          : {}),
                      },
                    }
                  : {}),
              },
            }
          : {}),
      };

      const checkups = await prisma.checkup.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: args.limit,
        include: {
          Training: {
            select: {
              id: true,
              plannedTo: true,
              completedAt: true,
              difficultyScore: true,
              executedDifficultyScore: true,
            },
          },
        },
      });

      const average = (values: number[]): number | null =>
        values.length
          ? values.reduce((sum, value) => sum + value, 0) / values.length
          : null;

      const burnoutScores = checkups
        .map((checkup) => checkup.burnoutScore)
        .filter((score): score is number => score !== null);

      const yesShare = (
        pick: (checkup: (typeof checkups)[number]) => boolean | null,
      ) => shareOfFlags(checkups.map(pick));

      return jsonResult({
        meta: {
          returned: checkups.length,
          limit: args.limit,
          order: "createdAt desc",
        },
        scales: {
          wellness:
            "sleep, nutrition — шкала 1–5; preWorkoutTaken, stressPresent — переключатели true/false, null — не отвечал",
          burnout:
            "ответы BAT-4 — шкала 1–5, burnoutScore — среднее четырёх ответов",
          burnoutThreshold: BURNOUT_THRESHOLD,
          flagShares: "проценты «да» среди тех, кто отвечал на переключатель",
        },
        summary: {
          sleepMean: average(checkups.map((checkup) => checkup.sleep)),
          nutritionMean: average(checkups.map((checkup) => checkup.nutrition)),
          preWorkoutTakenShare: yesShare((checkup) => checkup.preWorkoutTaken),
          stressPresentShare: yesShare((checkup) => checkup.stressPresent),
          burnoutScoreMean: average(burnoutScores),
          burnoutRiskCount: burnoutScores.filter((score) =>
            isBurnoutRisk(score),
          ).length,
          checkupsWithBurnout: burnoutScores.length,
        },
        items: checkups.map((checkup) => ({
          id: checkup.id,
          createdAt: checkup.createdAt,
          training: {
            id: checkup.Training.id,
            plannedTo: checkup.Training.plannedTo,
            completedAt: checkup.Training.completedAt,
            plannedDifficulty: checkup.Training.difficultyScore,
            executedDifficulty: checkup.Training.executedDifficultyScore,
          },
          sleep: checkup.sleep,
          nutrition: checkup.nutrition,
          preWorkoutTaken: checkup.preWorkoutTaken,
          stressPresent: checkup.stressPresent,
          burnout: {
            exhaustion: checkup.burnoutExhaustion,
            distance: checkup.burnoutDistance,
            cognitive: checkup.burnoutCognitive,
            emotional: checkup.burnoutEmotional,
            score: checkup.burnoutScore,
            isRisk:
              checkup.burnoutScore !== null
                ? isBurnoutRisk(checkup.burnoutScore)
                : null,
            threshold: BURNOUT_THRESHOLD,
          },
          difficultyChoice: checkup.difficultyChoice,
        })),
      });
    },
  );

  server.registerTool(
    "get_soreness",
    {
      title: "Крепатура и недогруженные мышцы",
      description:
        "Болезненность мышц после тренировок: последние оценки крепатуры (интенсивность NONE/LIGHT/MODERATE/SEVERE " +
        "по каждой мышце и через сколько дней после тренировки она заполнена), тренировка, которая ждёт оценки " +
        "крепатуры, и недогруженные мышцы с упражнениями-кандидатами. " +
        "Мышца считается недогруженной, если тренировалась минимум в 2 тренировках окна и более чем в половине " +
        "случаев болезненность была NONE или LIGHT. Размер окна задаётся параметром windowSize.",
      inputSchema: sorenessShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("get_soreness", z.object(sorenessShape), raw);
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const [awaiting, recent, underloaded] = await Promise.all([
        findTrainingAwaitingSoreness(ctx.userId),
        prisma.muscleSoreness.findMany({
          where: { userId: ctx.userId },
          orderBy: { createdAt: "desc" },
          take: args.limit,
          include: {
            Entries: {
              include: {
                Muscle: {
                  select: {
                    id: true,
                    title: true,
                    Group: { select: { id: true, title: true } },
                  },
                },
              },
            },
            Training: {
              select: { id: true, plannedTo: true, completedAt: true },
            },
          },
        }),
        // 0 — несуществующий id: без исключения текущей тренировки
        findUnderLoadedMuscles(
          ctx.userId,
          args.excludeTrainingId ?? 0,
          args.windowSize,
        ),
      ]);

      return jsonResult({
        windowSize: args.windowSize,
        rules: {
          underloaded:
            "мышца тренировалась минимум в 2 тренировках окна и более чем в половине случаев болезненность NONE или LIGHT",
          intensityScale:
            "NONE — нет, LIGHT — слабая, MODERATE — умеренная, SEVERE — сильная",
        },
        awaitingSoreness: awaiting,
        underloadedMuscles: underloaded.muscles,
        suggestedExercises: underloaded.exercises,
        recent: recent.map((soreness) => ({
          id: soreness.id,
          trainingId: soreness.trainingId,
          plannedTo: soreness.Training.plannedTo,
          completedAt: soreness.Training.completedAt,
          daysAfter: soreness.daysAfter,
          createdAt: soreness.createdAt,
          entries: soreness.Entries.map((entry) => ({
            muscleId: entry.muscleId,
            muscleTitle: entry.Muscle.title,
            groupTitle: entry.Muscle.Group.title,
            intensity: entry.intensity,
          })),
        })),
      });
    },
  );

  server.registerTool(
    "get_weight_history",
    {
      title: "История веса тела",
      description:
        "История веса тела пользователя (Weight): значение в килограммах и дата записи, от новых к старым. " +
        "Вместе с записями отдаётся сводка по выборке: минимум, максимум, среднее, первый и последний вес " +
        "и изменение между ними в килограммах и процентах.",
      inputSchema: weightHistoryShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "get_weight_history",
        z.object(weightHistoryShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const where: Prisma.WeightWhereInput = {
        userId: ctx.userId,
        ...(args.dateFrom || args.dateTo
          ? {
              createdAt: {
                ...(args.dateFrom
                  ? { gte: dateBoundary(args.dateFrom, "start") }
                  : {}),
                ...(args.dateTo
                  ? { lt: dateBoundary(args.dateTo, "end") }
                  : {}),
              },
            }
          : {}),
      };

      const weights = await prisma.weight.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: args.limit,
      });

      const values = weights.map((weight) => weight.value);
      const oldest = weights[weights.length - 1];
      const newest = weights[0];

      return jsonResult({
        meta: {
          returned: weights.length,
          limit: args.limit,
          order: "createdAt desc",
          unit: "кг",
        },
        summary:
          weights.length > 0
            ? {
                minKg: Math.min(...values),
                maxKg: Math.max(...values),
                meanKg:
                  values.reduce((sum, value) => sum + value, 0) / values.length,
                first: oldest
                  ? { value: oldest.value, createdAt: oldest.createdAt }
                  : null,
                last: newest
                  ? { value: newest.value, createdAt: newest.createdAt }
                  : null,
                changeKg: oldest && newest ? newest.value - oldest.value : null,
                changePercent:
                  oldest && newest && oldest.value !== 0
                    ? ((newest.value - oldest.value) / oldest.value) * 100
                    : null,
              }
            : null,
        items: weights.map((weight) => ({
          id: weight.id,
          value: weight.value,
          createdAt: weight.createdAt,
        })),
      });
    },
  );
}
