import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/tools/db";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";
import { dateBoundary, isoDate, parseInput } from "@/mcp/input";
import { computeTrainingDynamics } from "@/core/dynamics";
import { fetchTrainingMuscleStats } from "@/core/trainingMuscles";
import {
  getCurrentTrainingPeriodWithOptions,
  getUserTrainingPeriods,
} from "@/core/periods";
import { isBurnoutRisk, BURNOUT_THRESHOLD } from "@/core/burnout";
import {
  computeMuscleLoadBreakdown,
  computePurposeShares,
  resolveTrainingStatus,
  sumTrainingVolume,
  type TrainingStatus,
} from "@/core/trainingSummary";
import { PurposeName } from "@/tools/purposes";

const STATUS_VALUES = ["planned", "active", "done", "missed"] as const;

const STATUS_TITLE: Record<TrainingStatus, string> = {
  planned: "запланирована",
  active: "в процессе",
  done: "выполнена",
  missed: "не выполнена",
};

const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 50;

/** Начало текущих суток — граница между «запланирована» и «не выполнена». */
function startOfToday(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Статус тренировки в виде условия БД: фильтрация на стороне запроса, не в коде. */
function statusWhere(
  status: TrainingStatus | undefined,
  now: Date,
): Prisma.TrainingWhereInput {
  if (!status) return {};
  switch (status) {
    case "done":
      return { completedAt: { not: null } };
    case "active":
      return { startedAt: { not: null }, completedAt: null };
    case "planned":
      return {
        startedAt: null,
        completedAt: null,
        plannedTo: { gte: startOfToday(now) },
      };
    case "missed":
      return {
        startedAt: null,
        completedAt: null,
        plannedTo: { lt: startOfToday(now) },
      };
  }
}

const listTrainingsShape = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIST_LIMIT_MAX)
    .default(LIST_LIMIT_DEFAULT)
    .describe(
      `Сколько тренировок вернуть на страницу (1–${LIST_LIMIT_MAX}, по умолчанию ${LIST_LIMIT_DEFAULT}).`,
    ),
  cursor: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "id последней тренировки предыдущей страницы (поле meta.nextCursor).",
    ),
  status: z
    .enum(STATUS_VALUES)
    .optional()
    .describe(
      "Фильтр по статусу: planned — запланирована, active — начата, done — выполнена, missed — пропущена.",
    ),
  periodId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Показывать тренировки только этого тренировочного периода."),
  dateFrom: isoDate
    .optional()
    .describe("Нижняя граница даты тренировки (plannedTo), ISO 8601."),
  dateTo: isoDate
    .optional()
    .describe(
      "Верхняя граница даты тренировки (plannedTo), ISO 8601; дата без времени включает весь день.",
    ),
  muscleGroupId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Только тренировки, где есть упражнение с агонистом из этой группы мышц.",
    ),
  search: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Поиск по комментарию к тренировке (commonComment)."),
};

const getTrainingShape = {
  trainingId: z
    .number()
    .int()
    .positive()
    .describe("id тренировки (берётся из list_trainings)."),
};

export function registerTrainingTools(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerTool(
    "list_trainings",
    {
      title: "Список тренировок",
      description:
        "Список тренировок пользователя, от новых к старым, с пагинацией. " +
        "По каждой тренировке: статус (planned/active/done/missed), плановая и фактическая сложность " +
        "(условные единицы), подпись мышц muscleSignature, плановое время в минутах и фактическая длительность, " +
        "доли целей упражнений в процентах, тоннаж в кг и число повторений, разбивка нагрузки по группам мышц " +
        "с долями в процентах, число личных рекордов. " +
        "Фактическая сложность 0 означает «данных о выполнении нет», а не «было легко». " +
        "Для полной карточки используй get_training, для динамики — get_dynamics.",
      inputSchema: listTrainingsShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "list_trainings",
        z.object(listTrainingsShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const now = new Date();
      const where: Prisma.TrainingWhereInput = {
        userId: ctx.userId,
        ...statusWhere(args.status, now),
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
        ...(args.muscleGroupId
          ? {
              TrainingExercise: {
                some: {
                  Action: {
                    MusclesAgony: {
                      some: { Muscle: { groupId: args.muscleGroupId } },
                    },
                  },
                },
              },
            }
          : {}),
        ...(args.search
          ? { commonComment: { contains: args.search, mode: "insensitive" } }
          : {}),
      };

      const [rows, total] = await Promise.all([
        prisma.training.findMany({
          where,
          orderBy: [{ plannedTo: "desc" }, { id: "desc" }],
          take: args.limit + 1,
          ...(args.cursor ? { cursor: { id: args.cursor }, skip: 1 } : {}),
          include: {
            TrainingExercise: {
              orderBy: { priority: "asc" },
              select: {
                id: true,
                purpose: true,
                isPassed: true,
                liftedSum: true,
                liftedCountTotal: true,
                Action: {
                  select: {
                    id: true,
                    title: true,
                    alias: true,
                    isDurationBased: true,
                    MusclesAgony: {
                      select: {
                        Muscle: {
                          select: { Group: { select: { title: true } } },
                        },
                      },
                    },
                  },
                },
              },
            },
            MuscleLoad: {
              select: {
                plannedLoad: true,
                executedLoad: true,
                agonyCnt: true,
                MuscleGroup: { select: { title: true } },
              },
            },
            PersonalRecords: { select: { id: true, previousValue: true } },
          },
        }),
        prisma.training.count({ where }),
      ]);

      const hasMore = rows.length > args.limit;
      const items = hasMore ? rows.slice(0, args.limit) : rows;
      const nextCursor = hasMore ? items[items.length - 1].id : null;

      return jsonResult({
        meta: {
          total,
          limit: args.limit,
          nextCursor,
          hasMore,
          order: "plannedTo desc",
        },
        items: items.map((training) => {
          const status = resolveTrainingStatus(training, now);
          const isDone = status === "done";
          const exercises = training.TrainingExercise;
          const volume = sumTrainingVolume(exercises);

          // Нагрузка считается фоновой задачей: пока её нет, показываем доли упражнений
          const loads = training.MuscleLoad.length
            ? training.MuscleLoad.map((load) => ({
                title: load.MuscleGroup.title,
                plannedLoad: load.plannedLoad,
                executedLoad: load.executedLoad,
                agonyCnt: load.agonyCnt,
              }))
            : Object.entries(
                exercises.reduce<Record<string, number>>((acc, exercise) => {
                  for (const link of exercise.Action.MusclesAgony) {
                    const title = link.Muscle.Group.title;
                    acc[title] = (acc[title] ?? 0) + 1;
                  }
                  return acc;
                }, {}),
              ).map(([title, cnt]) => ({
                title,
                plannedLoad: 0,
                executedLoad: 0,
                agonyCnt: cnt,
              }));

          const actualMins =
            training.startedAt && training.completedAt
              ? Math.round(
                  (training.completedAt.getTime() -
                    training.startedAt.getTime()) /
                    60000,
                )
              : null;

          return {
            id: training.id,
            plannedTo: training.plannedTo,
            createdAt: training.createdAt,
            startedAt: training.startedAt,
            completedAt: training.completedAt,
            status,
            statusTitle: STATUS_TITLE[status],
            isCircuit: training.isCircuit,
            periodId: training.periodId,
            equipmentId: training.equipmentId,
            repeatedFromId: training.repeatedFromId,
            commonComment: training.commonComment,
            completeComment: training.completeComment,
            difficulty: {
              planned: training.difficultyScore,
              executed: isDone ? training.executedDifficultyScore : null,
              hasExecutedData: training.executedDifficultyScore > 0,
            },
            muscleSignature: training.muscleSignature,
            time: {
              plannedMins: Math.round(training.timeScoreInMins),
              actualMins,
            },
            exercisesCount: exercises.length,
            exerciseTitles: exercises.map(
              (exercise) => exercise.Action.alias || exercise.Action.title,
            ),
            purposes: computePurposeShares(
              exercises.map((exercise) => exercise.purpose),
            ),
            volume: {
              tonnageKg: volume.tonnageKg,
              reps: volume.reps,
            },
            muscleLoad: computeMuscleLoadBreakdown(loads, { executed: isDone }),
            personalRecords: {
              total: training.PersonalRecords.length,
              improved: training.PersonalRecords.filter(
                (record) => record.previousValue !== null,
              ).length,
            },
          };
        }),
      });
    },
  );

  server.registerTool(
    "get_training",
    {
      title: "Полная карточка тренировки",
      description:
        "Полная карточка одной тренировки: даты и статус, плановая и фактическая сложность, " +
        "подпись мышц и динамика относительно среднего по той же нити, разминка, упражнения с плановыми " +
        "подходами (вес в кг, повторы; для упражнений на длительность — секунды) и фактическими выполнениями, " +
        "оценки score по упражнениям, длительности подходов в секундах, мышцы по ролям (агонист/синергист/стабилизатор), " +
        "нагрузка по группам мышц, самочувствие (checkup), крепатура, личные рекорды этой тренировки.",
      inputSchema: getTrainingShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "get_training",
        z.object(getTrainingShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const { trainingId } = parsed.data;

      const training = await prisma.training.findFirst({
        where: { id: trainingId, userId: ctx.userId },
        include: {
          WarmUp: true,
          Period: {
            select: {
              id: true,
              startDate: true,
              endDate: true,
              isCurrent: true,
            },
          },
          Equipment: { select: { id: true, name: true, isDefault: true } },
          RepeatedFrom: { select: { id: true, plannedTo: true } },
          Checkup: true,
          MuscleSoreness: {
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
            },
          },
          MuscleLoad: {
            include: { MuscleGroup: { select: { id: true, title: true } } },
          },
        },
      });

      if (!training) {
        return errorResult(`Тренировка ${trainingId} не найдена`);
      }

      const [exercises, muscleStats, durations, records, threadTrainings] =
        await Promise.all([
          prisma.trainingExercise.findMany({
            where: { trainingId },
            orderBy: [{ priority: "asc" }, { id: "asc" }],
            include: {
              Action: {
                select: {
                  id: true,
                  title: true,
                  alias: true,
                  rig: true,
                  require: true,
                  base: true,
                  isDurationBased: true,
                  durationParamLabel: true,
                  durationParamUnit: true,
                },
              },
              ApproachGroup: {
                include: { Approaches: { orderBy: { priority: "asc" } } },
              },
              TrainingExerciseExecution: {
                orderBy: [{ priority: "asc" }, { id: "asc" }],
              },
              Score: { orderBy: { createdAt: "asc" } },
            },
          }),
          fetchTrainingMuscleStats(trainingId),
          prisma.trainingExerciseExecutionDuration.findMany({
            where: { trainingId },
            orderBy: { sequence: "asc" },
            include: {
              TrainingExercise: {
                select: {
                  id: true,
                  actionId: true,
                  Action: { select: { title: true, alias: true } },
                },
              },
            },
          }),
          prisma.personalRecord.findMany({
            where: { userId: ctx.userId, trainingId },
            orderBy: [{ achievedAt: "asc" }, { id: "asc" }],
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
          }),
          training.muscleSignature
            ? prisma.training.findMany({
                where: {
                  userId: ctx.userId,
                  muscleSignature: training.muscleSignature,
                  difficultyScore: { gt: 0 },
                },
                select: {
                  id: true,
                  difficultyScore: true,
                  muscleSignature: true,
                  plannedTo: true,
                },
                orderBy: { plannedTo: "asc" },
              })
            : Promise.resolve([]),
        ]);

      const now = new Date();
      const status = resolveTrainingStatus(training, now);
      const isDone = status === "done";
      const volume = sumTrainingVolume(exercises);
      const dynamics = computeTrainingDynamics(training, threadTrainings);

      return jsonResult({
        id: training.id,
        plannedTo: training.plannedTo,
        createdAt: training.createdAt,
        startedAt: training.startedAt,
        completedAt: training.completedAt,
        processedAt: training.processedAt,
        status,
        statusTitle: STATUS_TITLE[status],
        isCircuit: training.isCircuit,
        noWarmUp: training.noWarmUp,
        noFeedback: training.noFeedback,
        syncedFromMobile: training.syncedFromMobile,
        commonComment: training.commonComment,
        completeComment: training.completeComment,
        period: training.Period,
        equipment: training.Equipment,
        repeatedFrom: training.RepeatedFrom,
        difficulty: {
          planned: training.difficultyScore,
          executed: isDone ? training.executedDifficultyScore : null,
          hasExecutedData: training.executedDifficultyScore > 0,
        },
        muscleSignature: training.muscleSignature,
        dynamics: {
          ...dynamics,
          relativeToMeanUnit: "процент",
          note: "relativeToMean — отклонение плановой сложности от среднего по тренировкам с той же подписью мышц; null, если таких тренировок меньше трёх",
        },
        time: {
          plannedMins: Math.round(training.timeScoreInMins),
          timeScoreInSecs: training.timeScoreInSecs,
          timeScoredAt: training.timeScoredAt,
          actualMins:
            training.startedAt && training.completedAt
              ? Math.round(
                  (training.completedAt.getTime() -
                    training.startedAt.getTime()) /
                    60000,
                )
              : null,
        },
        warmUp: training.WarmUp,
        purposes: computePurposeShares(
          exercises.map((exercise) => exercise.purpose),
        ),
        volume: {
          tonnageKg: volume.tonnageKg,
          reps: volume.reps,
        },
        exercises: exercises.map((exercise) => ({
          id: exercise.id,
          priority: exercise.priority,
          actionId: exercise.actionId,
          actionTitle: exercise.Action.alias || exercise.Action.title,
          actionTitleFull: exercise.Action.title,
          rig: exercise.Action.rig,
          require: exercise.Action.require,
          base: exercise.Action.base,
          isDurationBased: exercise.Action.isDurationBased,
          durationParamLabel: exercise.Action.durationParamLabel,
          durationParamUnit: exercise.Action.durationParamUnit,
          purpose: exercise.purpose,
          purposeTitle: PurposeName[exercise.purpose],
          purposeId: exercise.purposeId,
          isPassed: exercise.isPassed,
          rating: exercise.rating,
          comment: exercise.comment,
          startedAt: exercise.startedAt,
          completedAt: exercise.completedAt,
          difficultyScore: exercise.difficultyScore,
          planned: {
            approaches: exercise.ApproachGroup.Approaches.map((approach) => ({
              id: approach.id,
              priority: approach.priority,
              weight: approach.weight,
              count: approach.count,
              isBoost: approach.isBoost,
            })),
            metrics: {
              sets: exercise.ApproachGroup.count,
              weightSumKg: exercise.ApproachGroup.sum,
              weightMeanKg: exercise.ApproachGroup.mean,
              weightMaxKg: exercise.ApproachGroup.max,
              repsTotal: exercise.ApproachGroup.countTotal,
              repsMean: exercise.ApproachGroup.countMean,
            },
          },
          executed: {
            approaches: exercise.TrainingExerciseExecution.map((execution) => ({
              id: execution.id,
              priority: execution.priority,
              approachId: execution.approachId,
              plannedWeight: execution.plannedWeigth,
              plannedCount: execution.plannedCount,
              liftedWeight: execution.liftedWeight,
              liftedCount: execution.liftedCount,
              isPassed: execution.isPassed,
              executedAt: execution.executedAt,
              rating: execution.rating,
              technique: execution.technique,
              cheating: execution.cheating,
              refusing: execution.refusing,
              burning: execution.burning,
              techniqueUpgrade: execution.techniqueUpgrade,
              useBelt: execution.useBelt,
              extraCount: execution.extraCount,
              comment: execution.comment,
            })),
            metrics: {
              tonnageKg: exercise.liftedSum,
              weightMeanKg: exercise.liftedMean,
              weightMaxKg: exercise.liftedMax,
              repsTotal: exercise.liftedCountTotal,
              repsMean: exercise.liftedCountMean,
            },
          },
          scores: exercise.Score.map((score) => ({
            id: score.id,
            createdAt: score.createdAt,
            purpose: score.purpose,
            score: score.score,
            coefficients: score.coefficients,
            normalized: {
              liftedSumNorm: score.liftedSumNorm,
              liftedMeanNorm: score.liftedMeanNorm,
              liftedMaxNorm: score.liftedMaxNorm,
              liftedCountTotalNorm: score.liftedCountTotalNorm,
              liftedCountMeanNorm: score.liftedCountMeanNorm,
            },
          })),
        })),
        executionDurations: durations.map((duration) => ({
          sequence: duration.sequence,
          seconds: duration.seconds,
          trainingExerciseId: duration.trainingExerciseId,
          actionId: duration.TrainingExercise.actionId,
          actionTitle:
            duration.TrainingExercise.Action.alias ||
            duration.TrainingExercise.Action.title,
          executionId: duration.executionId,
        })),
        muscles: muscleStats.map((stat) => ({
          muscleId: stat.muscleId,
          muscleTitle: stat.Muscle.title,
          groupTitle: stat.Muscle.Group.title,
          asAgonyCnt: stat.asAgonyCnt,
          asSynerCnt: stat.asSynerCnt,
          asStableCnt: stat.asStableCnt,
        })),
        muscleLoad: {
          rows: training.MuscleLoad.map((load) => ({
            muscleGroupId: load.muscleGroupId,
            muscleGroupTitle: load.MuscleGroup.title,
            plannedLoad: load.plannedLoad,
            executedLoad: load.executedLoad,
            agonyCnt: load.agonyCnt,
            synergyCnt: load.synergyCnt,
          })),
          breakdown: computeMuscleLoadBreakdown(
            training.MuscleLoad.map((load) => ({
              title: load.MuscleGroup.title,
              plannedLoad: load.plannedLoad,
              executedLoad: load.executedLoad,
              agonyCnt: load.agonyCnt,
            })),
            { executed: isDone },
          ),
          note: "сумма plannedLoad равна плановой сложности тренировки, сумма executedLoad — фактической",
        },
        checkup: training.Checkup
          ? {
              sleep: training.Checkup.sleep,
              nutrition: training.Checkup.nutrition,
              preWorkoutTaken: training.Checkup.preWorkoutTaken,
              stressPresent: training.Checkup.stressPresent,
              burnoutExhaustion: training.Checkup.burnoutExhaustion,
              burnoutDistance: training.Checkup.burnoutDistance,
              burnoutCognitive: training.Checkup.burnoutCognitive,
              burnoutEmotional: training.Checkup.burnoutEmotional,
              burnoutScore: training.Checkup.burnoutScore,
              isBurnoutRisk:
                training.Checkup.burnoutScore !== null
                  ? isBurnoutRisk(training.Checkup.burnoutScore)
                  : null,
              burnoutThreshold: BURNOUT_THRESHOLD,
              difficultyChoice: training.Checkup.difficultyChoice,
              createdAt: training.Checkup.createdAt,
            }
          : null,
        soreness: training.MuscleSoreness
          ? {
              daysAfter: training.MuscleSoreness.daysAfter,
              createdAt: training.MuscleSoreness.createdAt,
              entries: training.MuscleSoreness.Entries.map((entry) => ({
                muscleId: entry.muscleId,
                muscleTitle: entry.Muscle.title,
                groupTitle: entry.Muscle.Group.title,
                intensity: entry.intensity,
              })),
            }
          : null,
        personalRecords: records.map((record) => ({
          id: record.id,
          actionId: record.actionId,
          actionTitle: record.Action.alias || record.Action.title,
          isDurationBased: record.Action.isDurationBased,
          purpose: record.purpose,
          type: record.type,
          isAllTime: record.isAllTime,
          value: record.value,
          unit: record.Action.isDurationBased ? "секунды" : "кг",
          reps: record.reps,
          achievedAt: record.achievedAt,
          previousValue: record.previousValue,
          previousAt: record.previousAt,
          previousTrainingId: record.previousTrainingId,
          trainingExerciseId: record.trainingExerciseId,
        })),
      });
    },
  );

  server.registerTool(
    "get_current_period",
    {
      title: "Текущий тренировочный период",
      description:
        "Текущий тренировочный период пользователя: даты начала и окончания, флаг isCurrent, " +
        "опции стратегии прогрессии (шаг дисков, число подходов, дельты веса, пороги повторов — " +
        "в кг, повторах и секундах) и счётчики тренировок периода. " +
        "null в поле period означает, что текущего периода нет.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { currentPeriod, progressionOpts } =
        await getCurrentTrainingPeriodWithOptions(ctx.userId);

      if (!currentPeriod) {
        return jsonResult({
          period: null,
          progressionOpts: null,
          note: "у пользователя нет текущего тренировочного периода",
        });
      }

      const [trainingsTotal, completedTotal, lastTraining] = await Promise.all([
        prisma.training.count({
          where: { userId: ctx.userId, periodId: currentPeriod.id },
        }),
        prisma.training.count({
          where: {
            userId: ctx.userId,
            periodId: currentPeriod.id,
            completedAt: { not: null },
          },
        }),
        prisma.training.findFirst({
          where: { userId: ctx.userId, periodId: currentPeriod.id },
          orderBy: { plannedTo: "desc" },
          select: {
            id: true,
            plannedTo: true,
            completedAt: true,
            difficultyScore: true,
            executedDifficultyScore: true,
          },
        }),
      ]);

      return jsonResult({
        period: {
          id: currentPeriod.id,
          startDate: currentPeriod.startDate,
          endDate: currentPeriod.endDate,
          isCurrent: currentPeriod.isCurrent,
          createdAt: currentPeriod.createdAt,
        },
        progressionOpts,
        stats: {
          trainingsTotal,
          trainingsCompleted: completedTotal,
          daysSinceStart: Math.floor(
            (Date.now() - currentPeriod.startDate.getTime()) / 86400000,
          ),
        },
        lastTraining,
      });
    },
  );

  server.registerTool(
    "list_periods",
    {
      title: "Список тренировочных периодов",
      description:
        "Все тренировочные периоды пользователя, от новых к старым: id, даты начала и окончания, " +
        "признак текущего периода, число тренировок в периоде (всего и выполненных) и опции прогрессии периода. " +
        "Нужен, чтобы сравнивать периоды и понимать, в каких рамках считались периодические рекорды.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const periods = await getUserTrainingPeriods(ctx.userId);

      const [counts, opts] = await Promise.all([
        prisma.training.groupBy({
          by: ["periodId"],
          where: { userId: ctx.userId, periodId: { not: null } },
          _count: { _all: true },
        }),
        prisma.progressionStrategySimpleOpts.findMany({
          where: { userId: ctx.userId },
          select: {
            trainingPeriodId: true,
            equipmentStep: true,
            strengthPrepareSetsCount: true,
            strengthWorkingSetsCount: true,
            strengthWeightDelta: true,
            strengthRepThreshold: true,
            massSetsCount: true,
            massBigCountCoef: true,
            massWeightDelta: true,
            massAddDropSet: true,
            lossCountMax: true,
            lossCountStep: true,
            lossWeightDelta: true,
            lossMaxSets: true,
            resetMultiplier: true,
            durationSetsCount: true,
            durationStepSec: true,
            durationMaxSec: true,
            durationParamStep: true,
            durationMaxSets: true,
          },
        }),
      ]);

      const countsByPeriod = new Map(
        counts.map((row) => [row.periodId as number, row._count._all]),
      );
      const optsByPeriod = new Map(
        opts.map((row) => [row.trainingPeriodId, row]),
      );

      return jsonResult({
        meta: { total: periods.length, order: "startDate desc" },
        items: periods.map((period) => ({
          id: period.id,
          startDate: period.startDate,
          endDate: period.endDate,
          isCurrent: period.isCurrent,
          createdAt: period.createdAt,
          trainingsTotal: countsByPeriod.get(period.id) ?? 0,
          progressionOpts: optsByPeriod.get(period.id) ?? null,
        })),
      });
    },
  );
}
