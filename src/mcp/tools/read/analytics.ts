import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Prisma } from "@prisma/client";
import { PersonalRecordType, Purpose } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/tools/db";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";
import { dateBoundary, isoDate, parseInput } from "@/mcp/input";
import { computeBatchDynamics } from "@/core/dynamics";
import {
  compute4WeekMovingAverage,
  computeLikeForLikeComparisons,
  computeProcessLine,
} from "@/core/dynamicsPage";
import { ScoreCoefficients } from "@/core/scores";
import { computeMuscleLoadBreakdown } from "@/core/trainingSummary";
import { PurposeName } from "@/tools/purposes";

const PURPOSE_VALUES = [Purpose.STRENGTH, Purpose.MASS, Purpose.LOSS] as const;
const RECORD_TYPE_VALUES = [
  PersonalRecordType.MAX_WEIGHT,
  PersonalRecordType.MAX_VOLUME,
] as const;

const HISTORY_LIMIT_DEFAULT = 50;
const HISTORY_LIMIT_MAX = 200;
const DYNAMICS_LIMIT_DEFAULT = 100;
const DYNAMICS_LIMIT_MAX = 300;
const DYNAMICS_MONTHS_DEFAULT = 3;
const DYNAMICS_MONTHS_MAX = 24;

const exerciseHistoryShape = {
  actionId: z
    .number()
    .int()
    .positive()
    .describe("id упражнения (Action.id, берётся из search_exercises)."),
  purpose: z
    .enum(PURPOSE_VALUES)
    .optional()
    .describe(
      "Цель выполнения: STRENGTH — сила, MASS — масса, LOSS — снижение веса. Без фильтра вернутся все цели.",
    ),
  dateFrom: isoDate.optional().describe("Нижняя граница даты оценки, ISO 8601."),
  dateTo: isoDate
    .optional()
    .describe("Верхняя граница даты оценки, ISO 8601; дата без времени включает весь день."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(HISTORY_LIMIT_MAX)
    .default(HISTORY_LIMIT_DEFAULT)
    .describe(
      `Сколько последних точек вернуть (1–${HISTORY_LIMIT_MAX}, по умолчанию ${HISTORY_LIMIT_DEFAULT}).`,
    ),
};

const recordsShape = {
  mode: z
    .enum(["history", "current"])
    .default("history")
    .describe(
      "history — все записи рекордов по времени; current — действующие all-time рекорды, по одному на связку упражнение + цель + тип.",
    ),
  scope: z
    .enum(["all", "all_time", "period"])
    .default("all")
    .describe(
      "all — и абсолютные, и периодические рекорды; all_time — только абсолютные; period — только рекорды внутри периодов.",
    ),
  actionId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Только рекорды этого упражнения."),
  purpose: z.enum(PURPOSE_VALUES).optional().describe("Фильтр по цели."),
  type: z
    .enum(RECORD_TYPE_VALUES)
    .optional()
    .describe(
      "MAX_WEIGHT — максимальный вес подхода, MAX_VOLUME — тоннаж упражнения (для упражнений на длительность — сумма секунд).",
    ),
  periodId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Только рекорды, зафиксированные внутри этого периода."),
  includeBase: z
    .boolean()
    .default(false)
    .describe(
      "Включать «базу» — первые результаты без прежнего рекорда (previousValue = null). По умолчанию они скрыты, как в интерфейсе.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(HISTORY_LIMIT_MAX)
    .default(HISTORY_LIMIT_DEFAULT)
    .describe(
      `Сколько записей вернуть (1–${HISTORY_LIMIT_MAX}, по умолчанию ${HISTORY_LIMIT_DEFAULT}).`,
    ),
};

const dynamicsShape = {
  monthsBack: z
    .number()
    .int()
    .min(1)
    .max(DYNAMICS_MONTHS_MAX)
    .default(DYNAMICS_MONTHS_DEFAULT)
    .describe(
      `За сколько последних месяцев смотреть динамику (1–${DYNAMICS_MONTHS_MAX}, по умолчанию ${DYNAMICS_MONTHS_DEFAULT}). Игнорируется, если заданы dateFrom/dateTo.`,
    ),
  dateFrom: isoDate.optional().describe("Нижняя граница даты тренировки, ISO 8601."),
  dateTo: isoDate
    .optional()
    .describe("Верхняя граница даты тренировки, ISO 8601; дата без времени включает весь день."),
  periodId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Считать динамику только внутри этого периода."),
  muscleSignature: z
    .string()
    .min(1)
    .optional()
    .describe("Считать только одну нить — подпись мышц из list_trainings."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(DYNAMICS_LIMIT_MAX)
    .default(DYNAMICS_LIMIT_DEFAULT)
    .describe(
      `Сколько последних тренировок брать в расчёт (1–${DYNAMICS_LIMIT_MAX}, по умолчанию ${DYNAMICS_LIMIT_DEFAULT}).`,
    ),
};

const muscleLoadShape = {
  trainingId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Нагрузка одной тренировки. Если не задано, нагрузка агрегируется по периоду или диапазону дат.",
    ),
  periodId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Агрегировать нагрузку по тренировкам этого периода."),
  dateFrom: isoDate.optional().describe("Нижняя граница даты тренировки, ISO 8601."),
  dateTo: isoDate
    .optional()
    .describe("Верхняя граница даты тренировки, ISO 8601; дата без времени включает весь день."),
  muscleGroupId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Только эта группа мышц."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(DYNAMICS_LIMIT_MAX)
    .default(DYNAMICS_LIMIT_DEFAULT)
    .describe("Сколько групп вернуть (1–300, по умолчанию 100)."),
};

export function registerAnalyticsTools(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerTool(
    "get_exercise_history",
    {
      title: "История упражнения по оценкам score",
      description:
        "Динамика оценок TrainingExerciseScore по упражнению и цели: score (условные единицы, " +
        "растёт с ростом веса и объёма), нормированные логарифмы подъёмов, коэффициенты цели " +
        "(поле coefficients) и фактические подъёмы упражнения (тоннаж в кг, средний и максимальный вес в кг, " +
        "повторы). Точки отсортированы от старых к новым. Нужен, чтобы понять, растёт ли упражнение " +
        "и нет ли плато.",
      inputSchema: exerciseHistoryShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "get_exercise_history",
        z.object(exerciseHistoryShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const where: Prisma.TrainingExerciseScoreWhereInput = {
        userId: ctx.userId,
        actionId: args.actionId,
        ...(args.purpose ? { purpose: args.purpose } : {}),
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

      const [action, rows] = await Promise.all([
        prisma.action.findUnique({
          where: { id: args.actionId },
          select: {
            id: true,
            title: true,
            alias: true,
            base: true,
            rig: true,
            isDurationBased: true,
          },
        }),
        prisma.trainingExerciseScore.findMany({
          where,
          orderBy: { createdAt: "asc" },
          take: args.limit,
          include: {
            Exercise: {
              select: {
                id: true,
                trainingId: true,
                rating: true,
                difficultyScore: true,
                liftedSum: true,
                liftedMean: true,
                liftedMax: true,
                liftedCountTotal: true,
                liftedCountMean: true,
                Training: {
                  select: {
                    id: true,
                    plannedTo: true,
                    completedAt: true,
                    periodId: true,
                  },
                },
              },
            },
          },
        }),
      ]);

      if (!action) {
        return errorResult(`Упражнение ${args.actionId} не найдено`);
      }

      const first = rows[0];
      const last = rows[rows.length - 1];
      const scoreChangePercent =
        rows.length >= 2 && first.score !== 0
          ? ((last.score - first.score) / Math.abs(first.score)) * 100
          : null;

      return jsonResult({
        action: {
          id: action.id,
          title: action.alias || action.title,
          titleFull: action.title,
          base: action.base,
          rig: action.rig,
          isDurationBased: action.isDurationBased,
        },
        meta: {
          points: rows.length,
          limit: args.limit,
          order: "createdAt asc",
        },
        scoreCoefficients: ScoreCoefficients,
        scoreFormula:
          "score = Σ ln(x) · coef[purpose]; x — тоннаж, средний и максимальный вес, суммарное и среднее число повторений",
        summary: {
          firstScore: first?.score ?? null,
          lastScore: last?.score ?? null,
          scoreChangePercent,
          scoreChangeUnit: "процент",
        },
        points: rows.map((row) => ({
          id: row.id,
          createdAt: row.createdAt,
          purpose: row.purpose,
          purposeTitle: PurposeName[row.purpose],
          score: row.score,
          coefficients: row.coefficients,
          normalized: {
            liftedSumNorm: row.liftedSumNorm,
            liftedMeanNorm: row.liftedMeanNorm,
            liftedMaxNorm: row.liftedMaxNorm,
            liftedCountTotalNorm: row.liftedCountTotalNorm,
            liftedCountMeanNorm: row.liftedCountMeanNorm,
          },
          exercise: {
            trainingExerciseId: row.Exercise.id,
            trainingId: row.Exercise.trainingId,
            plannedTo: row.Exercise.Training.plannedTo,
            completedAt: row.Exercise.Training.completedAt,
            periodId: row.Exercise.Training.periodId,
            rating: row.Exercise.rating,
            difficultyScore: row.Exercise.difficultyScore,
            tonnageKg: row.Exercise.liftedSum,
            weightMeanKg: row.Exercise.liftedMean,
            weightMaxKg: row.Exercise.liftedMax,
            repsTotal: row.Exercise.liftedCountTotal,
            repsMean: row.Exercise.liftedCountMean,
          },
        })),
      });
    },
  );

  server.registerTool(
    "get_records",
    {
      title: "Личные рекорды",
      description:
        "Личные рекорды пользователя (PersonalRecord): MAX_WEIGHT — максимальный вес одного подхода в кг " +
        "(повторы рекордного подхода в reps, учитываются подходы не длиннее 3 повторений), " +
        "MAX_VOLUME — тоннаж упражнения в кг, а для упражнений на длительность — сумма секунд. " +
        "isAllTime отличает абсолютный рекорд от лучшего результата внутри периода; previousValue — " +
        "прежний лучший результат той же связки (null у «базы», первого результата). " +
        "mode=current отдаёт действующие рекорды по одному на связку упражнение + цель + тип.",
      inputSchema: recordsShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("get_records", z.object(recordsShape), raw);
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const where: Prisma.PersonalRecordWhereInput = {
        userId: ctx.userId,
        ...(args.actionId ? { actionId: args.actionId } : {}),
        ...(args.purpose ? { purpose: args.purpose } : {}),
        ...(args.type ? { type: args.type } : {}),
        ...(args.periodId ? { periodId: args.periodId } : {}),
        ...(args.scope === "all_time"
          ? { isAllTime: true }
          : args.scope === "period"
            ? { isAllTime: false }
            : {}),
        ...(args.includeBase ? {} : { previousValue: { not: null } }),
      };

      const records = await prisma.personalRecord.findMany({
        where,
        orderBy: [{ achievedAt: "desc" }, { id: "desc" }],
        take: args.limit,
        ...(args.mode === "current"
          ? { distinct: ["actionId", "purpose", "type"] }
          : {}),
        include: {
          Action: {
            select: {
              id: true,
              title: true,
              alias: true,
              isDurationBased: true,
            },
          },
        },
      });

      return jsonResult({
        meta: {
          mode: args.mode,
          scope: args.scope,
          limit: args.limit,
          returned: records.length,
          order: "achievedAt desc",
        },
        items: records.map((record) => ({
          id: record.id,
          actionId: record.actionId,
          actionTitle: record.Action.alias || record.Action.title,
          isDurationBased: record.Action.isDurationBased,
          purpose: record.purpose,
          purposeTitle: PurposeName[record.purpose],
          type: record.type,
          isAllTime: record.isAllTime,
          value: record.value,
          unit: record.Action.isDurationBased ? "секунды" : "кг",
          reps: record.reps,
          achievedAt: record.achievedAt,
          trainingId: record.trainingId,
          trainingExerciseId: record.trainingExerciseId,
          periodId: record.periodId,
          previousValue: record.previousValue,
          previousTrainingId: record.previousTrainingId,
          previousAt: record.previousAt,
          delta:
            record.previousValue !== null
              ? record.value - record.previousValue
              : null,
        })),
      });
    },
  );

  server.registerTool(
    "get_dynamics",
    {
      title: "Динамика тренировок «про одно и то же»",
      description:
        "Нить динамики: сравнение тренировок с одинаковой подписью мышц (muscleSignature). " +
        "thread — по каждой тренировке: плановая сложность, отклонение от среднего по той же нити " +
        "в процентах (relativeToMean = (d − mean)/mean · 100, нужно не меньше трёх тренировок нити) " +
        "и спарклайн до 8 последних точек. likeForLike — сравнение с предыдущей тренировкой той же нити " +
        "по фактической сложности: delta = (cur − prev)/prev · 100 в процентах и число дней между ними. " +
        "processLine — линия процесса по выполненным тренировкам и скользящее среднее за 4 недели. " +
        "Фактическая сложность 0 означает «данных о выполнении нет».",
      inputSchema: dynamicsShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("get_dynamics", z.object(dynamicsShape), raw);
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const now = new Date();
      const dateFrom = args.dateFrom
        ? dateBoundary(args.dateFrom, "start")
        : new Date(
            now.getFullYear(),
            now.getMonth() - args.monthsBack,
            now.getDate(),
          );
      const dateTo = args.dateTo ? dateBoundary(args.dateTo, "end") : null;

      const baseWhere: Prisma.TrainingWhereInput = {
        userId: ctx.userId,
        ...(args.periodId ? { periodId: args.periodId } : {}),
        ...(args.muscleSignature
          ? { muscleSignature: args.muscleSignature }
          : {}),
        plannedTo: {
          gte: dateFrom,
          ...(dateTo ? { lt: dateTo } : {}),
        },
      };

      const [threadTrainings, executedTrainings] = await Promise.all([
        prisma.training.findMany({
          where: { ...baseWhere, difficultyScore: { gt: 0 } },
          orderBy: [{ plannedTo: "desc" }, { id: "desc" }],
          take: args.limit,
          select: {
            id: true,
            plannedTo: true,
            difficultyScore: true,
            muscleSignature: true,
          },
        }),
        prisma.training.findMany({
          where: { ...baseWhere, executedDifficultyScore: { gt: 0 } },
          orderBy: [{ plannedTo: "desc" }, { id: "desc" }],
          take: args.limit,
          include: {
            Period: {
              select: { id: true, startDate: true, endDate: true },
            },
            PersonalRecords: { select: { id: true, achievedAt: true } },
          },
        }),
      ]);

      const dynamicsMap = computeBatchDynamics(threadTrainings);
      const processLine = computeProcessLine(executedTrainings);
      const movingAverage = compute4WeekMovingAverage(processLine);
      const likeForLike = computeLikeForLikeComparisons(executedTrainings);

      const bySignature = new Map<
        string,
        { count: number; sum: number; mean: number }
      >();
      for (const training of threadTrainings) {
        if (!training.muscleSignature) continue;
        const item = bySignature.get(training.muscleSignature) ?? {
          count: 0,
          sum: 0,
          mean: 0,
        };
        item.count += 1;
        item.sum += training.difficultyScore;
        item.mean = item.sum / item.count;
        bySignature.set(training.muscleSignature, item);
      }

      return jsonResult({
        window: {
          dateFrom,
          dateTo,
          limit: args.limit,
          threadTrainings: threadTrainings.length,
          executedTrainings: executedTrainings.length,
        },
        notes: [
          "relativeToMean и sparkline считаются по плановой сложности тренировок с той же подписью мышц",
          "likeForLike и processLine считаются только по тренировкам с фактической сложностью больше нуля",
          "delta в likeForLike — процент изменения фактической сложности к предыдущей тренировке той же нити",
        ],
        threads: Array.from(bySignature.entries()).map(([signature, item]) => ({
          muscleSignature: signature,
          trainingsCount: item.count,
          meanPlannedDifficulty: item.mean,
        })),
        thread: threadTrainings.map((training) => {
          const dynamics = dynamicsMap.get(training.id);
          return {
            trainingId: training.id,
            plannedTo: training.plannedTo,
            muscleSignature: training.muscleSignature,
            plannedDifficulty: training.difficultyScore,
            relativeToMean: dynamics?.relativeToMean ?? null,
            meanDifficulty: dynamics?.meanDifficulty ?? null,
            sparkline: dynamics?.sparkline ?? [],
            hasEnoughData: dynamics?.hasEnoughData ?? false,
          };
        }),
        likeForLike,
        processLine: {
          points: processLine,
          movingAverage4w: movingAverage,
        },
      });
    },
  );

  server.registerTool(
    "get_muscle_load",
    {
      title: "Нагрузка по группам мышц",
      description:
        "Нагрузка на группы мышц (TrainingMuscleLoad). По одной тренировке: plannedLoad и executedLoad " +
        "каждой группы, число упражнений в роли агониста и синергиста, доли групп в процентах. " +
        "За период или диапазон дат: суммы plannedLoad и executedLoad по группам и число тренировок, " +
        "где группа нагружалась. Сумма plannedLoad по всем группам равна плановой сложности тренировки, " +
        "сумма executedLoad — фактической; executedLoad = 0 означает «данных о выполнении нет».",
      inputSchema: muscleLoadShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "get_muscle_load",
        z.object(muscleLoadShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      if (args.trainingId) {
        const training = await prisma.training.findFirst({
          where: { id: args.trainingId, userId: ctx.userId },
          select: {
            id: true,
            plannedTo: true,
            completedAt: true,
            difficultyScore: true,
            executedDifficultyScore: true,
            muscleSignature: true,
            MuscleLoad: {
              where: args.muscleGroupId
                ? { muscleGroupId: args.muscleGroupId }
                : undefined,
              include: {
                MuscleGroup: { select: { id: true, title: true } },
              },
              orderBy: { plannedLoad: "desc" },
            },
          },
        });

        if (!training) {
          return errorResult(`Тренировка ${args.trainingId} не найдена`);
        }

        const loads = training.MuscleLoad.map((load) => ({
          title: load.MuscleGroup.title,
          plannedLoad: load.plannedLoad,
          executedLoad: load.executedLoad,
          agonyCnt: load.agonyCnt,
        }));

        return jsonResult({
          scope: "training",
          training: {
            id: training.id,
            plannedTo: training.plannedTo,
            completedAt: training.completedAt,
            plannedDifficulty: training.difficultyScore,
            executedDifficulty: training.executedDifficultyScore,
            muscleSignature: training.muscleSignature,
          },
          rows: training.MuscleLoad.map((load) => ({
            muscleGroupId: load.muscleGroupId,
            muscleGroupTitle: load.MuscleGroup.title,
            plannedLoad: load.plannedLoad,
            executedLoad: load.executedLoad,
            agonyCnt: load.agonyCnt,
            synergyCnt: load.synergyCnt,
          })),
          breakdown: computeMuscleLoadBreakdown(loads, {
            executed: training.completedAt !== null,
          }),
          unit: "условные единицы сложности; доли в breakdown — проценты",
        });
      }

      const where: Prisma.TrainingMuscleLoadWhereInput = {
        userId: ctx.userId,
        ...(args.muscleGroupId ? { muscleGroupId: args.muscleGroupId } : {}),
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
      };

      const grouped = await prisma.trainingMuscleLoad.groupBy({
        by: ["muscleGroupId"],
        where,
        _sum: { plannedLoad: true, executedLoad: true },
        _count: { _all: true },
        orderBy: { _sum: { plannedLoad: "desc" } },
        take: args.limit,
      });

      const groupIds = grouped.map((row) => row.muscleGroupId);
      const groups = groupIds.length
        ? await prisma.muscleGroup.findMany({
            where: { id: { in: groupIds } },
            select: { id: true, title: true },
          })
        : [];
      const titles = new Map(groups.map((group) => [group.id, group.title]));

      const plannedTotal = grouped.reduce(
        (sum, row) => sum + (row._sum.plannedLoad ?? 0),
        0,
      );
      const executedTotal = grouped.reduce(
        (sum, row) => sum + (row._sum.executedLoad ?? 0),
        0,
      );

      return jsonResult({
        scope: args.periodId ? "period" : "range",
        filter: {
          periodId: args.periodId ?? null,
          dateFrom: args.dateFrom ?? null,
          dateTo: args.dateTo ?? null,
        },
        totals: {
          plannedLoad: plannedTotal,
          executedLoad: executedTotal,
        },
        rows: grouped.map((row) => ({
          muscleGroupId: row.muscleGroupId,
          muscleGroupTitle: titles.get(row.muscleGroupId) ?? null,
          plannedLoad: row._sum.plannedLoad ?? 0,
          executedLoad: row._sum.executedLoad ?? 0,
          plannedSharePercent:
            plannedTotal > 0
              ? ((row._sum.plannedLoad ?? 0) / plannedTotal) * 100
              : 0,
          executedSharePercent:
            executedTotal > 0
              ? ((row._sum.executedLoad ?? 0) / executedTotal) * 100
              : 0,
          trainingsCount: row._count._all,
        })),
        unit: "условные единицы сложности; доли — проценты",
      });
    },
  );
}
