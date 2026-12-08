import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Purpose } from "@prisma/client";
import { prisma } from "@/tools/db";
import type { PrismaTransactionClient } from "@/tools/types";
import type { McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";

import {
  checkApproachesEditable,
  checkDifficultyLimit,
  checkDuplicateExercise,
  checkPlannedToNotPast,
  checkTrainingEditable,
  requireWriteScope,
  type GuardResult,
} from "@/mcp/guards";
import { createExercise } from "@/core/exercises";
import { replaceTrainingApproachGroup } from "@/core/approachGroups";
import type { ApproachData } from "@/core/approaches";
import {
  calculateStats,
  findInfoForCalculateStatsForApproach,
} from "@/core/stats";
import { recomputeTrainingMuscleStats } from "@/core/trainingMuscles";
import {
  recalculateExerciseDifficulty,
  recalculateTrainingDifficulty,
} from "@/core/difficulty/recalculate";
import { recomputeTrainingMuscleLoad } from "@/core/muscleLoad/recalculate";
import { TrainingTimeAvgScorer } from "@/core/trainingTime/avgScorer";
import {
  createTrainingPeriod,
  endCurrentTrainingPeriod,
  getCurrentTrainingPeriod,
  pickOnlyOptsFromItem,
  updateProgressionStrategySimpleOpts,
} from "@/core/periods";
import { ExtraApproachesBoostStrategy } from "@/core/difficulty/extraApproachesBoost";
import type { TrainingExerciseWithApproaches } from "@/core/difficulty/boostStrategy";

/**
 * Инструменты записи. Каждый проходит guardrails из `src/mcp/guards.ts` и
 * повторяет тот же набор пересчётов, что и веб-экшены:
 * `recomputeTrainingMuscleStats` → `recalculateTrainingDifficulty` →
 * `recomputeTrainingMuscleLoad` внутри транзакции, `TrainingTimeAvgScorer` —
 * после коммита.
 *
 * Порядок для агента: preview_training → validate_plan → create_training +
 * add_exercise_to_training.
 */

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;

const PurposeEnum = z.enum(["MASS", "STRENGTH", "LOSS"]);

const CreateTrainingArgs = z.object({
  plannedTo: z
    .string()
    .describe("дата тренировки в ISO, например 2026-12-10T10:00:00Z"),
  equipmentId: z.number().int().positive().optional(),
});

const RepeatTrainingArgs = z.object({
  trainingId: z.number().int().positive(),
  plannedTo: z.string().describe("дата новой тренировки в ISO"),
});

const AddExerciseArgs = z.object({
  trainingId: z.number().int().positive(),
  actionId: z.number().int().positive(),
  purpose: PurposeEnum,
});

const RemoveExerciseArgs = z.object({
  exerciseId: z.number().int().positive(),
});

const UpdateApproachesArgs = z.object({
  trainingId: z.number().int().positive(),
  groupId: z
    .number()
    .int()
    .positive()
    .describe("id группы подходов упражнения в этой тренировке"),
  approaches: z
    .array(
      z.object({
        weight: z.number().min(0),
        count: z.number().int().min(0),
        priority: z.number().int().min(0).optional(),
        isBoost: z.boolean().optional(),
      }),
    )
    .min(1),
});

const UpdateTrainingArgs = z.object({
  trainingId: z.number().int().positive(),
  plannedTo: z.string().optional(),
  isCircuit: z.boolean().optional(),
  commonComment: z.string().nullish(),
  equipmentId: z.number().int().positive().optional(),
  noWarmUp: z.boolean().optional(),
});

const TrainingIdArgs = z.object({
  trainingId: z.number().int().positive(),
});

const ProgressionOptsArgs = z.object({
  opts: z.object({
    equipmentStep: z.number().positive().optional(),
    strengthWorkingSetsCount: z.number().int().min(1).optional(),
    strengthPrepareSetsCount: z.number().int().min(0).optional(),
    strengthWeightDelta: z.number().positive().optional(),
    strengthRepThreshold: z.number().int().min(1).optional(),
    massSetsCount: z.number().int().min(1).optional(),
    massBigCountCoef: z.number().positive().optional(),
    massWeightDelta: z.number().positive().optional(),
    massAddDropSet: z.boolean().optional(),
    lossCountStep: z.number().int().min(1).optional(),
    lossCountMax: z.number().int().min(1).optional(),
    lossWeightDelta: z.number().positive().optional(),
    lossMaxSets: z.number().int().min(1).optional(),
    resetMultiplier: z.number().int().min(1).optional(),
    durationSetsCount: z.number().int().min(1).optional(),
    durationStepSec: z.number().int().min(1).optional(),
    durationMaxSec: z.number().int().min(1).optional(),
    durationParamStep: z.number().positive().optional(),
    durationMaxSets: z.number().int().min(1).optional(),
  }),
});

const WeightArgs = z.object({
  value: z.number().positive(),
});

const EmptyArgs = z.object({});

function fail(e: unknown): CallToolResult {
  return errorResult(e instanceof Error ? e.message : String(e));
}

function blocked(result: GuardResult): CallToolResult | null {
  return result.ok ? null : errorResult(result.error);
}

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Права → валидация → обработчик; исключения наружу не пробрасываются. */
export function writeTool<A extends z.ZodTypeAny>(
  ctx: McpAuthContext,
  schema: A,
  handler: (args: z.infer<A>) => Promise<CallToolResult>,
) {
  return async (rawArgs: unknown): Promise<CallToolResult> => {
    const scope = requireWriteScope(ctx);
    if (!scope.ok) return errorResult(scope.error);

    const parsed = schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return errorResult(`Некорректный вход: ${parsed.error.message}`);
    }

    try {
      return await handler(parsed.data);
    } catch (e) {
      return fail(e);
    }
  };
}

function difficultyWarnings(difficultyScore: number): string[] {
  const { warning } = checkDifficultyLimit(difficultyScore);
  return warning ? [warning] : [];
}

async function scoreTrainingTime(trainingId: number): Promise<void> {
  try {
    await new TrainingTimeAvgScorer().score(trainingId);
  } catch (e) {
    console.error("Не удалось оценить время тренировки", trainingId, e);
  }
}

/** Тот же набор пересчётов, что в веб-экшенах, внутри транзакции. */
async function recomputeTraining(
  tx: PrismaTransactionClient,
  trainingId: number,
  exerciseIds: number[] = [],
): Promise<number> {
  await recomputeTrainingMuscleStats(trainingId, tx);
  for (const exerciseId of exerciseIds) {
    await recalculateExerciseDifficulty(exerciseId, tx);
  }
  const difficultyScore = await recalculateTrainingDifficulty(trainingId, tx);
  await recomputeTrainingMuscleLoad(trainingId, tx);
  return difficultyScore;
}

async function ensureWarmUp(trainingId: number): Promise<void> {
  try {
    await prisma.trainingWarmUp.create({ data: { trainingId } });
  } catch {
    // разминка уже есть — уникальное ограничение, как в handleCreateTraining
  }
}

type TrainingOwner = {
  id: number;
  startedAt: Date | null;
  completedAt: Date | null;
};

async function loadOwnedTraining(
  trainingId: number,
  userId: string,
): Promise<TrainingOwner | null> {
  return prisma.training.findFirst({
    where: { id: trainingId, userId },
    select: { id: true, startedAt: true, completedAt: true },
  });
}

export function registerWriteTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "create_training",
    {
      title: "Создать тренировку",
      description:
        "Создаёт пустую тренировку в текущем периоде (при необходимости период создаётся). " +
        "Порядок для агента: preview_training → validate_plan → create_training + add_exercise_to_training.",
      inputSchema: {
        plannedTo: CreateTrainingArgs.shape.plannedTo,
        equipmentId: CreateTrainingArgs.shape.equipmentId,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, CreateTrainingArgs, async (args) => {
      const plannedTo = parseDate(args.plannedTo);
      if (!plannedTo) return errorResult("Некорректная дата plannedTo");
      const dateGuard = blocked(checkPlannedToNotPast(plannedTo));
      if (dateGuard) return dateGuard;

      const userInfo = await prisma.userInfo.findFirst({
        where: { userId: ctx.userId },
        select: { purpose: true },
      });

      const period =
        (await getCurrentTrainingPeriod(ctx.userId)) ??
        (await createTrainingPeriod(ctx.userId));

      const equipment = args.equipmentId
        ? await prisma.equipment.findFirst({
            where: { id: args.equipmentId, userId: ctx.userId },
            select: { id: true, name: true },
          })
        : await prisma.equipment.findFirst({
            where: { userId: ctx.userId, isDefault: true },
            select: { id: true, name: true },
          });
      if (!equipment) return errorResult("Набор оборудования не найден");

      const training = await prisma.training.create({
        data: {
          plannedTo,
          userId: ctx.userId,
          periodId: period.id,
          equipmentId: equipment.id,
          ...(userInfo?.purpose === "LOSS" ? { isCircuit: true } : {}),
        },
        select: {
          id: true,
          plannedTo: true,
          equipmentId: true,
          periodId: true,
          isCircuit: true,
        },
      });

      await ensureWarmUp(training.id);

      return jsonResult({
        training,
        equipment,
        warnings: [],
      });
    }),
  );

  server.registerTool(
    "repeat_training",
    {
      title: "Повторить тренировку",
      description:
        "Создаёт новую тренировку с тем же составом упражнений и текущими планами подходов. " +
        "Пересчитывает статистику мышц, сложность и нагрузку по группам.",
      inputSchema: {
        trainingId: RepeatTrainingArgs.shape.trainingId,
        plannedTo: RepeatTrainingArgs.shape.plannedTo,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, RepeatTrainingArgs, async (args) => {
      const plannedTo = parseDate(args.plannedTo);
      if (!plannedTo) return errorResult("Некорректная дата plannedTo");
      const dateGuard = blocked(checkPlannedToNotPast(plannedTo));
      if (dateGuard) return dateGuard;

      const source = await prisma.training.findFirst({
        where: { id: args.trainingId, userId: ctx.userId },
        select: {
          id: true,
          equipmentId: true,
          TrainingExercise: {
            orderBy: { priority: "asc" },
            select: { actionId: true, purpose: true },
          },
        },
      });
      if (!source) return errorResult("Тренировка не найдена");

      const userInfo = await prisma.userInfo.findFirst({
        where: { userId: ctx.userId },
        select: { purpose: true },
      });

      const period =
        (await getCurrentTrainingPeriod(ctx.userId)) ??
        (await createTrainingPeriod(ctx.userId));

      const created = await prisma.$transaction(async (tx) => {
        const training = await tx.training.create({
          data: {
            plannedTo,
            userId: ctx.userId,
            periodId: period.id,
            equipmentId: source.equipmentId,
            repeatedFromId: source.id,
            ...(userInfo?.purpose === "LOSS" ? { isCircuit: true } : {}),
          },
          select: { id: true, plannedTo: true, equipmentId: true, periodId: true },
        });

        for (const exercise of source.TrainingExercise) {
          await createExercise(
            training.id,
            exercise.actionId,
            exercise.purpose as Purpose,
            ctx.userId,
            tx,
          );
        }

        const difficultyScore = await recomputeTraining(tx, training.id);
        return { training, difficultyScore };
      });

      await ensureWarmUp(created.training.id);
      await scoreTrainingTime(created.training.id);

      return jsonResult({
        training: created.training,
        repeatedFromId: source.id,
        exercises: source.TrainingExercise.length,
        difficultyScore: created.difficultyScore,
        warnings: difficultyWarnings(created.difficultyScore),
      });
    }),
  );

  server.registerTool(
    "add_exercise_to_training",
    {
      title: "Добавить упражнение в тренировку",
      description:
        "Добавляет упражнение в не начатую тренировку и пересчитывает статистику мышц, " +
        "сложность и нагрузку по группам. Дубликат движения отклоняется. " +
        "Порядок для агента: preview_training → validate_plan → create_training + add_exercise_to_training.",
      inputSchema: {
        trainingId: AddExerciseArgs.shape.trainingId,
        actionId: AddExerciseArgs.shape.actionId,
        purpose: AddExerciseArgs.shape.purpose,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, AddExerciseArgs, async (args) => {
      const training = await loadOwnedTraining(args.trainingId, ctx.userId);
      if (!training) return errorResult("Тренировка не найдена");
      const editable = blocked(checkTrainingEditable(training));
      if (editable) return editable;

      const existed = await prisma.trainingExercise.findFirst({
        where: { trainingId: args.trainingId, actionId: args.actionId },
        select: { id: true, actionId: true },
      });
      const duplicate = blocked(
        checkDuplicateExercise(existed ? [existed.actionId] : [], args.actionId),
      );
      if (duplicate) return duplicate;

      const result = await prisma.$transaction(async (tx) => {
        const exercise = await createExercise(
          args.trainingId,
          args.actionId,
          args.purpose,
          ctx.userId,
          tx,
        );
        const difficultyScore = await recomputeTraining(tx, args.trainingId);
        return { exerciseId: exercise.id, difficultyScore };
      });

      await scoreTrainingTime(args.trainingId);

      return jsonResult({
        trainingId: args.trainingId,
        exerciseId: result.exerciseId,
        difficultyScore: result.difficultyScore,
        warnings: difficultyWarnings(result.difficultyScore),
      });
    }),
  );

  server.registerTool(
    "remove_exercise_from_training",
    {
      title: "Удалить упражнение из тренировки",
      description:
        "Удаляет упражнение из не начатой тренировки и пересчитывает статистику мышц, " +
        "сложность и нагрузку по группам.",
      inputSchema: {
        exerciseId: RemoveExerciseArgs.shape.exerciseId,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, RemoveExerciseArgs, async (args) => {
      const exercise = await prisma.trainingExercise.findFirst({
        where: { id: args.exerciseId, Training: { userId: ctx.userId } },
        select: {
          id: true,
          trainingId: true,
          actionId: true,
          Training: { select: { startedAt: true, completedAt: true } },
        },
      });
      if (!exercise) return errorResult("Упражнение не найдено");
      const editable = blocked(checkTrainingEditable(exercise.Training));
      if (editable) return editable;

      const difficultyScore = await prisma.$transaction(async (tx) => {
        await tx.trainingExercise.delete({ where: { id: exercise.id } });
        return recomputeTraining(tx, exercise.trainingId);
      });

      await scoreTrainingTime(exercise.trainingId);

      return jsonResult({
        trainingId: exercise.trainingId,
        removedExerciseId: exercise.id,
        difficultyScore,
        warnings: difficultyWarnings(difficultyScore),
      });
    }),
  );

  server.registerTool(
    "update_training_approaches",
    {
      title: "Обновить план подходов",
      description:
        "Меняет план подходов у упражнения тренировки: создаётся новая группа и " +
        "переподставляется упражнениям, старые подходы не удаляются. Отклоняется, если " +
        "по упражнению уже есть подходы с данными.",
      inputSchema: {
        trainingId: UpdateApproachesArgs.shape.trainingId,
        groupId: UpdateApproachesArgs.shape.groupId,
        approaches: UpdateApproachesArgs.shape.approaches,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, UpdateApproachesArgs, async (args) => {
      const training = await loadOwnedTraining(args.trainingId, ctx.userId);
      if (!training) return errorResult("Тренировка не найдена");
      const editable = blocked(checkTrainingEditable(training));
      if (editable) return editable;

      const exercises = await prisma.trainingExercise.findMany({
        where: {
          trainingId: args.trainingId,
          approachGroupId: args.groupId,
        },
        select: { id: true },
      });
      if (exercises.length === 0) {
        return errorResult("В тренировке нет упражнения с этой группой подходов");
      }

      const executions = await prisma.trainingExerciseExecution.findMany({
        where: { exerciseId: { in: exercises.map((exercise) => exercise.id) } },
        select: {
          executedAt: true,
          liftedCount: true,
          liftedWeight: true,
          isPassed: true,
        },
      });
      const dataGuard = blocked(checkApproachesEditable(executions));
      if (dataGuard) return dataGuard;

      const info = await findInfoForCalculateStatsForApproach(args.groupId);
      if (!info) return errorResult("Группа подходов не найдена");
      if (
        info.actionrig === "OTHER" &&
        !info.isDurationBased &&
        info.userweight == null
      ) {
        return errorResult(
          "Не найдено ни одной записи веса тела — статистику подходов не посчитать",
        );
      }

      const approaches: ApproachData[] = args.approaches.map(
        (approach, index) => ({
          weight: approach.weight,
          count: approach.count,
          priority: approach.priority ?? index,
          isBoost: approach.isBoost,
        }),
      );
      const stats = calculateStats(
        approaches,
        info.actionrig,
        info.userweight ?? 0,
        info.isDurationBased,
      );

      type Outcome =
        | {
            ok: true;
            newGroupId: number;
            exerciseIds: number[];
            published: boolean;
            difficultyScore: number;
          }
        | { ok: false; error: string };

      const result = await prisma.$transaction(async (tx): Promise<Outcome> => {
        const replaced = await replaceTrainingApproachGroup(tx, {
          trainingId: args.trainingId,
          groupId: args.groupId,
          approaches,
          stats,
        });
        if (!replaced.ok) return replaced;

        const difficultyScore = await recomputeTraining(
          tx,
          args.trainingId,
          replaced.exerciseIds,
        );
        return { ...replaced, difficultyScore };
      });

      if (!result.ok) return errorResult(result.error);

      await scoreTrainingTime(args.trainingId);

      return jsonResult({
        trainingId: args.trainingId,
        newGroupId: result.newGroupId,
        exerciseIds: result.exerciseIds,
        published: result.published,
        difficultyScore: result.difficultyScore,
        warnings: difficultyWarnings(result.difficultyScore),
      });
    }),
  );

  server.registerTool(
    "update_training",
    {
      title: "Обновить тренировку",
      description:
        "Меняет дату, набор оборудования, признак круговой тренировки, комментарий и " +
        "отказ от разминки. Перенос возможен только на будущую дату; начатую и завершённую " +
        "тренировку менять нельзя.",
      inputSchema: {
        trainingId: UpdateTrainingArgs.shape.trainingId,
        plannedTo: UpdateTrainingArgs.shape.plannedTo,
        isCircuit: UpdateTrainingArgs.shape.isCircuit,
        commonComment: UpdateTrainingArgs.shape.commonComment,
        equipmentId: UpdateTrainingArgs.shape.equipmentId,
        noWarmUp: UpdateTrainingArgs.shape.noWarmUp,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, UpdateTrainingArgs, async (args) => {
      const training = await loadOwnedTraining(args.trainingId, ctx.userId);
      if (!training) return errorResult("Тренировка не найдена");
      const editable = blocked(checkTrainingEditable(training));
      if (editable) return editable;

      const data: {
        plannedTo?: Date;
        isCircuit?: boolean;
        commonComment?: string | null;
        equipmentId?: number;
        noWarmUp?: boolean;
      } = {};

      if (args.plannedTo !== undefined) {
        const plannedTo = parseDate(args.plannedTo);
        if (!plannedTo) return errorResult("Некорректная дата plannedTo");
        const dateGuard = blocked(checkPlannedToNotPast(plannedTo));
        if (dateGuard) return dateGuard;
        data.plannedTo = plannedTo;
      }
      if (args.isCircuit !== undefined) data.isCircuit = args.isCircuit;
      if (args.commonComment !== undefined) data.commonComment = args.commonComment;
      if (args.noWarmUp !== undefined) data.noWarmUp = args.noWarmUp;

      if (args.equipmentId !== undefined) {
        const equipment = await prisma.equipment.findFirst({
          where: { id: args.equipmentId, userId: ctx.userId },
          select: { id: true },
        });
        if (!equipment) return errorResult("Набор оборудования не найден");
        data.equipmentId = equipment.id;
      }

      if (Object.keys(data).length === 0) {
        return errorResult("Не передано ни одного поля для изменения");
      }

      const updated = await prisma.training.update({
        where: { id: args.trainingId },
        data,
        select: {
          id: true,
          plannedTo: true,
          isCircuit: true,
          commonComment: true,
          equipmentId: true,
          noWarmUp: true,
        },
      });

      await scoreTrainingTime(args.trainingId);

      return jsonResult({ training: updated, warnings: [] });
    }),
  );

  server.registerTool(
    "delete_training",
    {
      title: "Удалить тренировку",
      description:
        "Удаляет тренировку вместе с упражнениями и подходами. Начатую и завершённую " +
        "тренировку удалить нельзя.",
      inputSchema: {
        trainingId: TrainingIdArgs.shape.trainingId,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, TrainingIdArgs, async (args) => {
      const training = await loadOwnedTraining(args.trainingId, ctx.userId);
      if (!training) return errorResult("Тренировка не найдена");
      const editable = blocked(checkTrainingEditable(training));
      if (editable) return editable;

      await prisma.training.delete({ where: { id: args.trainingId } });

      return jsonResult({ deletedTrainingId: args.trainingId, warnings: [] });
    }),
  );

  server.registerTool(
    "create_period",
    {
      title: "Начать новый период",
      description:
        "Создаёт новый тренировочный период: текущий закрывается датой окончания, " +
        "опции прогрессии переносятся из последнего периода.",
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, EmptyArgs, async () => {
      const period = await createTrainingPeriod(ctx.userId);
      return jsonResult({
        period: {
          id: period.id,
          startDate: period.startDate,
          isCurrent: period.isCurrent,
        },
        warnings: [],
      });
    }),
  );

  server.registerTool(
    "end_period",
    {
      title: "Завершить текущий период",
      description: "Закрывает текущий тренировочный период датой окончания.",
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, EmptyArgs, async () => {
      const period = await endCurrentTrainingPeriod(ctx.userId);
      if (!period) return errorResult("Текущий период не найден");
      return jsonResult({
        period: {
          id: period.id,
          startDate: period.startDate,
          endDate: period.endDate,
          isCurrent: period.isCurrent,
        },
        warnings: [],
      });
    }),
  );

  server.registerTool(
    "update_progression_opts",
    {
      title: "Обновить опции прогрессии",
      description:
        "Меняет опции простой стратегии прогрессии текущего периода. Передаются только " +
        "те поля, которые нужно изменить; остальные остаются прежними.",
      inputSchema: {
        opts: ProgressionOptsArgs.shape.opts,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, ProgressionOptsArgs, async (args) => {
      const current = await prisma.progressionStrategySimpleOpts.findFirst({
        where: { userId: ctx.userId, TrainingPeriod: { isCurrent: true } },
      });
      if (!current) {
        return errorResult("У текущего периода нет опций прогрессии");
      }

      const merged = pickOnlyOptsFromItem({ ...current, ...args.opts });
      await updateProgressionStrategySimpleOpts(current.id, merged);

      return jsonResult({ optsId: current.id, opts: merged, warnings: [] });
    }),
  );

  server.registerTool(
    "add_weight",
    {
      title: "Записать вес тела",
      description:
        "Добавляет запись веса тела. Вес тела нужен для расчёта статистики подходов " +
        "у упражнений со своим весом.",
      inputSchema: {
        value: WeightArgs.shape.value,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, WeightArgs, async (args) => {
      const weight = await prisma.weight.create({
        data: { userId: ctx.userId, value: args.value },
        select: { id: true, value: true, createdAt: true },
      });
      return jsonResult({ weight, warnings: [] });
    }),
  );

  const boostHandler = (mode: "apply" | "revert") =>
    writeTool(ctx, TrainingIdArgs, async (args) => {
      const training = await prisma.training.findFirst({
        where: { id: args.trainingId, userId: ctx.userId },
        include: {
          TrainingExercise: {
            include: {
              ApproachGroup: {
                include: { Approaches: { orderBy: { priority: "asc" } } },
              },
            },
          },
        },
      });
      if (!training) return errorResult("Тренировка не найдена");
      const editable = blocked(checkTrainingEditable(training));
      if (editable) return editable;

      const exercises: TrainingExerciseWithApproaches[] =
        training.TrainingExercise.map((exercise) => ({
          id: exercise.id,
          approachGroupId: exercise.approachGroupId,
          approachGroup: exercise.ApproachGroup,
        }));

      const strategy = new ExtraApproachesBoostStrategy();
      if (mode === "apply") {
        await strategy.apply(exercises);
      } else {
        await strategy.revert(exercises);
      }

      const difficultyScore = await prisma.$transaction(async (tx) =>
        recomputeTraining(
          tx,
          args.trainingId,
          exercises.map((exercise) => exercise.id),
        ),
      );

      await scoreTrainingTime(args.trainingId);

      return jsonResult({
        trainingId: args.trainingId,
        exercises: exercises.length,
        difficultyScore,
        warnings: difficultyWarnings(difficultyScore),
      });
    });

  server.registerTool(
    "apply_difficulty_boost",
    {
      title: "Усложнить тренировку",
      description:
        "Добавляет по одному дополнительному подходу (isBoost) к каждому упражнению " +
        "не начатой тренировки и пересчитывает сложность и нагрузку.",
      inputSchema: {
        trainingId: TrainingIdArgs.shape.trainingId,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    boostHandler("apply"),
  );

  server.registerTool(
    "revert_difficulty_boost",
    {
      title: "Отменить усложнение тренировки",
      description:
        "Удаляет все дополнительные подходы (isBoost) у упражнений не начатой тренировки " +
        "и пересчитывает сложность и нагрузку.",
      inputSchema: {
        trainingId: TrainingIdArgs.shape.trainingId,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    boostHandler("revert"),
  );
}
