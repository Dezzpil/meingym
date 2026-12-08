import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Purpose } from "@prisma/client";
import { prisma } from "@/tools/db";
import type { McpAuthContext } from "@/mcp/auth";
import { decimalToNumber, errorResult, jsonResult } from "@/mcp/result";

import { getCurrentTrainingPeriodWithOptions } from "@/core/periods";
import {
  previewTraining,
  simulateNextProgression,
  type PreviewExerciseInput,
} from "@/core/simulation";
import {
  validatePlanAgainstEquipment,
  type EquipmentRigConstraint,
  type PlanExercise,
} from "@/core/equipmentConstraints";

/**
 * Симуляция: следующие подходы по прогрессии, предпросмотр тренировки и
 * проверка плана против оборудования. Ни один инструмент ничего не пишет в БД.
 */

const PurposeEnum = z.enum(["MASS", "STRENGTH", "LOSS"]);

const SetSchema = z.object({
  weight: z.number().min(0),
  count: z.number().int().min(0),
});

const NextProgressionArgs = z.object({
  actionId: z.number().int().positive(),
  purpose: PurposeEnum.optional(),
});

const PreviewTrainingArgs = z.object({
  exercises: z
    .array(
      z.object({
        actionId: z.number().int().positive(),
        purpose: PurposeEnum.optional(),
        sets: z.array(SetSchema).optional(),
      }),
    )
    .min(1),
});

const ValidatePlanArgs = z.object({
  exercises: z
    .array(
      z.object({
        actionId: z.number().int().positive(),
        sets: z.array(SetSchema).default([]),
      }),
    )
    .min(1),
  equipmentId: z.number().int().positive().optional(),
});

type PlanApproach = {
  weight: number;
  count: number;
  priority: number;
  isBoost: boolean;
};

type CurrentPlan = {
  currentApproachGroupId: number;
  CurrentApproachGroup: { id: number; Approaches: PlanApproach[] };
} | null;

async function loadCurrentPlan(
  actionId: number,
  userId: string,
  purpose: Purpose,
): Promise<CurrentPlan> {
  const select = {
    currentApproachGroupId: true,
    CurrentApproachGroup: {
      select: {
        id: true,
        Approaches: {
          orderBy: { priority: "asc" as const },
          select: { weight: true, count: true, priority: true, isBoost: true },
        },
      },
    },
  };

  switch (purpose) {
    case "MASS":
      return prisma.actionMass.findFirst({ where: { actionId, userId }, select });
    case "STRENGTH":
      return prisma.actionStrength.findFirst({
        where: { actionId, userId },
        select,
      });
    default:
      return prisma.actionLoss.findFirst({ where: { actionId, userId }, select });
  }
}

async function loadUserPurpose(userId: string): Promise<Purpose | null> {
  const info = await prisma.userInfo.findFirst({
    where: { userId },
    select: { purpose: true },
  });
  return info?.purpose ?? null;
}

async function loadActions(actionIds: number[]) {
  return prisma.action.findMany({
    where: { id: { in: actionIds } },
    select: {
      id: true,
      title: true,
      alias: true,
      base: true,
      rig: true,
      require: true,
      isDurationBased: true,
      MusclesAgony: {
        select: { Muscle: { select: { groupId: true, sizeFactor: true } } },
      },
      MusclesSynergy: {
        select: { Muscle: { select: { groupId: true, sizeFactor: true } } },
      },
    },
  });
}

function uniqueIds(ids: number[]): number[] {
  return Array.from(new Set(ids));
}

export function registerSimulationTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "get_next_progression",
    {
      title: "Следующие подходы по прогрессии",
      description:
        "Симуляция: какие подходы предложит прогрессия на следующую тренировку. " +
        "Берёт последние выполненные подходы упражнения и опции текущего периода, " +
        "ничего не записывает в БД. Если выполнений нет — вернёт ошибку, а не пустой план.",
      inputSchema: {
        actionId: z
          .number()
          .int()
          .positive()
          .describe("id упражнения (Action.id)"),
        purpose: PurposeEnum.optional().describe(
          "цель упражнения; по умолчанию — цель из профиля пользователя",
        ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (rawArgs) => {
      const parsed = NextProgressionArgs.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }
      const { actionId } = parsed.data;

      const action = await prisma.action.findUnique({
        where: { id: actionId },
        select: {
          id: true,
          title: true,
          alias: true,
          rig: true,
          bigCount: true,
          oneDumbbell: true,
          isDurationBased: true,
          durationParamLabel: true,
        },
      });
      if (!action) return errorResult("Упражнение не найдено");

      let purpose: Purpose;
      if (action.isDurationBased) {
        purpose = "LOSS";
      } else if (parsed.data.purpose) {
        purpose = parsed.data.purpose;
      } else {
        const userPurpose = await loadUserPurpose(ctx.userId);
        if (!userPurpose) {
          return errorResult("У пользователя не заполнен профиль — укажи purpose");
        }
        purpose = userPurpose;
      }

      const plan = await loadCurrentPlan(actionId, ctx.userId, purpose);
      if (!plan) {
        return errorResult(
          "Для упражнения ещё нет плана подходов по этой цели — прогрессию считать не от чего",
        );
      }

      const lastExercise = await prisma.trainingExercise.findFirst({
        where: {
          actionId,
          purpose,
          Training: { userId: ctx.userId },
          TrainingExerciseExecution: {
            some: { liftedCount: { gt: 0 }, isPassed: false },
          },
        },
        orderBy: [
          { Training: { completedAt: { sort: "desc", nulls: "last" } } },
          { id: "desc" },
        ],
        select: {
          id: true,
          trainingId: true,
          Training: { select: { id: true, plannedTo: true, completedAt: true } },
          TrainingExerciseExecution: {
            where: { liftedCount: { gt: 0 }, isPassed: false },
            orderBy: { priority: "asc" },
            select: { liftedWeight: true, liftedCount: true, priority: true },
          },
        },
      });

      const { currentPeriod, progressionOpts } =
        await getCurrentTrainingPeriodWithOptions(ctx.userId);

      const plannedSets = plan.CurrentApproachGroup.Approaches.map((approach) => ({
        weight: approach.weight,
        count: approach.count,
        priority: approach.priority,
        isBoost: approach.isBoost,
      }));
      const executedSets = (lastExercise?.TrainingExerciseExecution ?? []).map(
        (execution) => ({
          weight: execution.liftedWeight,
          count: execution.liftedCount,
          priority: execution.priority,
        }),
      );

      const result = simulateNextProgression({
        action,
        purpose,
        planned: plannedSets,
        executed: executedSets,
        opts: progressionOpts,
      });
      if (!result.ok) return errorResult(result.error);

      return jsonResult({
        action: {
          id: action.id,
          title: action.alias || action.title,
          rig: action.rig,
          isDurationBased: action.isDurationBased,
        },
        purpose,
        strategy: result.strategy,
        periodId: currentPeriod?.id ?? null,
        progressionOpts: progressionOpts ?? null,
        sourceTraining: lastExercise
          ? {
              id: lastExercise.Training.id,
              plannedTo: lastExercise.Training.plannedTo,
              completedAt: lastExercise.Training.completedAt,
            }
          : null,
        plannedSets,
        executedSets,
        nextSets: result.sets,
      });
    },
  );

  server.registerTool(
    "preview_training",
    {
      title: "Предпросмотр тренировки",
      description:
        "Симуляция тренировки без записи в БД: плановая сложность, оценка времени, " +
        "нагрузка по группам мышц и подпись «про одно и то же». " +
        "Порядок для агента: preview_training → validate_plan → create_training + add_exercise_to_training.",
      inputSchema: {
        exercises: z
          .array(
            z.object({
              actionId: z.number().int().positive(),
              purpose: PurposeEnum.optional(),
              sets: z
                .array(SetSchema)
                .optional()
                .describe(
                  "подходы плана; если не передать — берётся текущий план упражнения по цели",
                ),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (rawArgs) => {
      const parsed = PreviewTrainingArgs.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }

      const actions = await loadActions(
        uniqueIds(parsed.data.exercises.map((item) => item.actionId)),
      );
      const byId = new Map(actions.map((action) => [action.id, action]));

      const userPurpose = await loadUserPurpose(ctx.userId);
      const weight = await prisma.weight.findFirst({
        where: { userId: ctx.userId },
        orderBy: { createdAt: "desc" },
        select: { value: true, createdAt: true },
      });

      const exercises: PreviewExerciseInput[] = [];
      for (const item of parsed.data.exercises) {
        const action = byId.get(item.actionId);
        if (!action) {
          return errorResult(`Упражнение ${item.actionId} не найдено`);
        }

        const purpose: Purpose = action.isDurationBased
          ? "LOSS"
          : (item.purpose ?? userPurpose ?? "STRENGTH");

        let sets = item.sets;
        if (!sets) {
          const plan = await loadCurrentPlan(action.id, ctx.userId, purpose);
          if (!plan) {
            return errorResult(
              `Для упражнения ${action.id} нет текущего плана подходов по цели ${purpose} — передай sets явно`,
            );
          }
          sets = plan.CurrentApproachGroup.Approaches.map((approach) => ({
            weight: approach.weight,
            count: approach.count,
          }));
        }

        exercises.push({
          actionId: action.id,
          title: action.alias || action.title,
          action: {
            base: action.base,
            rig: action.rig,
            isDurationBased: action.isDurationBased,
          },
          purpose,
          sets,
          agony: action.MusclesAgony.map((link) => ({
            groupId: link.Muscle.groupId,
            sizeFactor: link.Muscle.sizeFactor,
          })),
          synergy: action.MusclesSynergy.map((link) => ({
            groupId: link.Muscle.groupId,
            sizeFactor: link.Muscle.sizeFactor,
          })),
        });
      }

      const result = previewTraining({
        exercises,
        userWeight: weight ? weight.value : null,
      });
      if (!result.ok) return errorResult(result.error);

      return jsonResult({
        userWeight: weight ? { value: weight.value, createdAt: weight.createdAt } : null,
        ...result,
      });
    },
  );

  server.registerTool(
    "validate_plan",
    {
      title: "Проверка плана против оборудования",
      description:
        "Проверяет план против набора оборудования: есть ли нужный снаряд (rig) и " +
        "требование (require), попадают ли веса в [minWeight, maxWeight] и в шаг диска. " +
        "Возвращает структурированный список нарушений. " +
        "Порядок для агента: preview_training → validate_plan → create_training + add_exercise_to_training.",
      inputSchema: {
        exercises: z
          .array(
            z.object({
              actionId: z.number().int().positive(),
              sets: z.array(SetSchema).default([]),
            }),
          )
          .min(1),
        equipmentId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("набор оборудования; по умолчанию — набор по умолчанию"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (rawArgs) => {
      const parsed = ValidatePlanArgs.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }

      const actions = await loadActions(
        uniqueIds(parsed.data.exercises.map((item) => item.actionId)),
      );
      const byId = new Map(actions.map((action) => [action.id, action]));

      const equipment = parsed.data.equipmentId
        ? await prisma.equipment.findFirst({
            where: { id: parsed.data.equipmentId, userId: ctx.userId },
            include: { Rigs: true, Requires: true },
          })
        : ((await prisma.equipment.findFirst({
            where: { userId: ctx.userId, isDefault: true },
            include: { Rigs: true, Requires: true },
          })) ??
          (await prisma.equipment.findFirst({
            where: { userId: ctx.userId },
            orderBy: { id: "asc" },
            include: { Rigs: true, Requires: true },
          })));

      const plan: PlanExercise[] = [];
      for (const item of parsed.data.exercises) {
        const action = byId.get(item.actionId);
        if (!action) {
          return errorResult(`Упражнение ${item.actionId} не найдено`);
        }
        plan.push({
          actionId: action.id,
          title: action.alias || action.title,
          rig: action.rig,
          require: action.require,
          isDurationBased: action.isDurationBased,
          sets: item.sets,
        });
      }

      const rigs: EquipmentRigConstraint[] = (equipment?.Rigs ?? []).map((rig) => ({
        type: rig.type,
        minWeight: decimalToNumber(rig.minWeight) ?? 0,
        step: decimalToNumber(rig.step) ?? 0,
        maxWeight: decimalToNumber(rig.maxWeight) ?? 0,
      }));
      const requires = (equipment?.Requires ?? []).map((require) => require.type);

      const result = validatePlanAgainstEquipment(plan, { rigs, requires });

      return jsonResult({
        ...result,
        equipment: equipment
          ? { id: equipment.id, name: equipment.name, rigs, requires }
          : null,
        warnings: equipment
          ? []
          : ["У пользователя нет ни одного набора оборудования"],
      });
    },
  );
}
