import { Prisma } from "@prisma/client";
import type {
  PersonalRecordType,
  PlanTargetDirection,
  PlanTargetKind,
  Purpose,
} from "@prisma/client";
import { prisma } from "@/tools/db";
import {
  createTrainingPeriod,
  getCurrentTrainingPeriod,
  pickOnlyOptsFromItem,
  updateProgressionStrategySimpleOpts,
} from "@/core/periods";
import type { ProgressionStrategySimpleOptsType } from "@/core/progression/strategy/simple";
import {
  buildSchedule,
  computeEndDate,
  extendEndDate,
  parsePreferredTime,
  planSlotMove,
  PLAN_DURATION_WEEKS,
  PLAN_TRAININGS_PER_WEEK,
  startOfUtcDay,
} from "@/core/planSchedule";
import { createExercise } from "@/core/exercises";
import { measureBaseline, targetUnit } from "@/core/planReview";
import {
  ensureWarmUp,
  recomputeTraining,
  scoreTrainingTime,
} from "@/core/trainingRecompute";

export type PlanTargetInput = {
  kind: PlanTargetKind;
  actionId?: number | null;
  purpose?: Purpose | null;
  muscleGroupId?: number | null;
  recordType?: PersonalRecordType | null;
  targetValue: number;
  unit?: string | null;
  direction?: PlanTargetDirection;
};

export type CreatePlanInput = {
  userId: string;
  goalText: string;
  durationWeeks: number;
  trainingsPerWeek: number;
  preferredDays?: number[];
  preferredTime?: string | null;
  startDate?: Date;
  /** Закрыть текущий период и начать новый под план. */
  newPeriod?: boolean;
  targets?: PlanTargetInput[];
  progressionOpts?: Partial<ProgressionStrategySimpleOptsType> | null;
};

export type UpdatePlanInput = {
  goalText?: string;
  durationWeeks?: number;
  trainingsPerWeek?: number;
  preferredDays?: number[];
  preferredTime?: string | null;
  progressionOpts?: Partial<ProgressionStrategySimpleOptsType> | null;
  targets?: PlanTargetInput[];
};

export type PlanTemplateInput = {
  name: string;
  focus?: string | null;
  exercises: { actionId: number; purpose: Purpose; priority?: number }[];
};

export type MaterializeResult = {
  created: { slotId: number; trainingId: number; plannedTo: Date; difficultyScore: number }[];
  skipped: { slotId: number; plannedTo: Date; reason: string }[];
  warnings: string[];
};

const PLAN_INCLUDE = {
  Targets: true,
  Templates: {
    orderBy: { name: "asc" as const },
    include: {
      Exercises: {
        orderBy: { priority: "asc" as const },
        include: { Action: { select: { id: true, title: true, alias: true } } },
      },
    },
  },
  Slots: {
    orderBy: { plannedTo: "asc" as const },
    include: {
      Template: { select: { id: true, name: true } },
      Training: {
        select: { id: true, startedAt: true, completedAt: true, plannedTo: true },
      },
    },
  },
  OptsChanges: { orderBy: { changedAt: "desc" as const } },
} satisfies Prisma.TrainingPlanInclude;

function assertPlanShape(input: {
  goalText: string;
  durationWeeks: number;
  trainingsPerWeek: number;
  preferredTime?: string | null;
}): void {
  if (!input.goalText.trim()) {
    throw new Error("Цель плана не может быть пустой");
  }
  if (!PLAN_DURATION_WEEKS.includes(input.durationWeeks as 2 | 4 | 6 | 8)) {
    throw new Error("Длительность плана — 2, 4, 6 или 8 недель");
  }
  if (
    !PLAN_TRAININGS_PER_WEEK.includes(input.trainingsPerWeek as 2 | 3 | 4)
  ) {
    throw new Error("Регулярность — 2, 3 или 4 тренировки в неделю");
  }
  if (input.preferredTime && !parsePreferredTime(input.preferredTime)) {
    throw new Error("Удобное время должно быть в формате HH:MM");
  }
}

function assertTarget(target: PlanTargetInput): void {
  if (!Number.isFinite(target.targetValue)) {
    throw new Error("targetValue должен быть числом");
  }
  const needsAction =
    target.kind === "EXERCISE_RESULT" ||
    target.kind === "EXERCISE_SCORE" ||
    target.kind === "RECORD";
  if (needsAction && !target.actionId) {
    throw new Error(`Для цели ${target.kind} нужен actionId`);
  }
  if (target.kind === "RECORD" && !target.recordType) {
    throw new Error("Для цели RECORD нужен recordType");
  }
  if (target.kind === "MUSCLE_LOAD" && !target.muscleGroupId) {
    throw new Error("Для цели MUSCLE_LOAD нужен muscleGroupId");
  }
}

async function loadOwnedPlan(userId: string, planId: number) {
  const plan = await prisma.trainingPlan.findFirst({
    where: { id: planId, userId },
    include: PLAN_INCLUDE,
  });
  if (!plan) throw new Error("План не найден");
  return plan;
}

/**
 * Планы закрытых периодов уходят в архив: период может закрыться без участия плана
 * (пользователь пропал, начат новый период), а статус плана обязан это отражать.
 */
export async function archivePlansOfClosedPeriods(
  userId: string,
): Promise<number> {
  const { count } = await prisma.trainingPlan.updateMany({
    where: {
      userId,
      status: { in: ["DRAFT", "ACTIVE"] },
      Period: { isCurrent: false },
    },
    data: { status: "ARCHIVED" },
  });
  return count;
}

export async function listPlans(userId: string) {
  await archivePlansOfClosedPeriods(userId);
  return prisma.trainingPlan.findMany({
    where: { userId },
    orderBy: [{ status: "asc" }, { startDate: "desc" }],
    include: {
      Period: { select: { id: true, startDate: true, endDate: true, isCurrent: true } },
      _count: { select: { Slots: true, Targets: true, Templates: true } },
    },
  });
}

export async function loadPlan(userId: string, planId: number) {
  await archivePlansOfClosedPeriods(userId);
  return loadOwnedPlan(userId, planId);
}

export async function getActivePlan(userId: string) {
  await archivePlansOfClosedPeriods(userId);
  return prisma.trainingPlan.findFirst({
    where: { userId, status: "ACTIVE" },
    orderBy: { startDate: "desc" },
    include: PLAN_INCLUDE,
  });
}

type PlanTargetRow = {
  kind: PlanTargetKind;
  actionId: number | null;
  purpose: Purpose | null;
  muscleGroupId: number | null;
  recordType: PersonalRecordType | null;
  baselineValue: number;
  targetValue: number;
  unit: string;
  direction: PlanTargetDirection;
};

async function buildTargets(
  userId: string,
  targets: PlanTargetInput[],
  startDate: Date,
): Promise<PlanTargetRow[]> {
  const rows: PlanTargetRow[] = [];
  for (const target of targets) {
    assertTarget(target);
    const baselineValue = await measureBaseline(userId, target, startDate);
    rows.push({
      kind: target.kind,
      actionId: target.actionId ?? null,
      purpose: target.purpose ?? null,
      muscleGroupId: target.muscleGroupId ?? null,
      recordType: target.recordType ?? null,
      baselineValue,
      targetValue: target.targetValue,
      unit: target.unit ?? targetUnit(target),
      direction: target.direction ?? ("UP" as PlanTargetDirection),
    });
  }
  return rows;
}

export async function createPlan(input: CreatePlanInput) {
  assertPlanShape(input);

  const period = input.newPeriod
    ? await createTrainingPeriod(input.userId)
    : ((await getCurrentTrainingPeriod(input.userId)) ??
      (await createTrainingPeriod(input.userId)));

  const warnings: string[] = [];
  if (input.newPeriod) {
    warnings.push("Текущий период закрыт, под план начат новый период");
  }

  const existingActive = await prisma.trainingPlan.findFirst({
    where: { userId: input.userId, periodId: period.id, status: "ACTIVE" },
    select: { id: true },
  });
  if (existingActive) {
    warnings.push(
      `В периоде уже есть активный план #${existingActive.id} — новый создан как черновик`,
    );
  }

  const startDate = input.startDate ?? new Date();
  const endDate = computeEndDate(startDate, input.durationWeeks);
  const targets = await buildTargets(
    input.userId,
    input.targets ?? [],
    startDate,
  );

  const plan = await prisma.trainingPlan.create({
    data: {
      userId: input.userId,
      periodId: period.id,
      goalText: input.goalText.trim(),
      durationWeeks: input.durationWeeks,
      startDate,
      endDate,
      trainingsPerWeek: input.trainingsPerWeek,
      preferredDays: input.preferredDays ?? [],
      preferredTime: input.preferredTime ?? null,
      progressionOpts: input.progressionOpts
        ? (input.progressionOpts as Prisma.InputJsonValue)
        : undefined,
      Targets: { create: targets },
    },
    include: PLAN_INCLUDE,
  });

  return { plan, period, warnings };
}

export async function updatePlan(
  userId: string,
  planId: number,
  patch: UpdatePlanInput,
) {
  const plan = await loadOwnedPlan(userId, planId);
  if (plan.status === "ARCHIVED") {
    throw new Error("Архивный план нельзя менять");
  }

  const next = {
    goalText: patch.goalText ?? plan.goalText,
    durationWeeks: patch.durationWeeks ?? plan.durationWeeks,
    trainingsPerWeek: patch.trainingsPerWeek ?? plan.trainingsPerWeek,
    preferredTime:
      patch.preferredTime === undefined ? plan.preferredTime : patch.preferredTime,
  };
  assertPlanShape(next);

  const data: Prisma.TrainingPlanUpdateInput = {
    goalText: next.goalText.trim(),
    durationWeeks: next.durationWeeks,
    trainingsPerWeek: next.trainingsPerWeek,
    preferredDays: patch.preferredDays ?? plan.preferredDays,
    preferredTime: next.preferredTime,
  };
  if (patch.durationWeeks !== undefined) {
    data.endDate = computeEndDate(plan.startDate, patch.durationWeeks);
  }
  if (patch.progressionOpts !== undefined) {
    data.progressionOpts = patch.progressionOpts
      ? (patch.progressionOpts as Prisma.InputJsonValue)
      : Prisma.DbNull;
  }

  const warnings: string[] = [];
  if (patch.durationWeeks !== undefined && patch.durationWeeks < plan.durationWeeks) {
    warnings.push(
      "Длительность сокращена — слоты за новым концом плана останутся, пересобери расписание",
    );
  }

  await prisma.$transaction(async (tx) => {
    if (patch.targets) {
      await tx.planTarget.deleteMany({ where: { planId } });
      const targets = await buildTargets(userId, patch.targets, plan.startDate);
      if (targets.length > 0) {
        await tx.planTarget.createMany({
          data: targets.map((target) => ({ ...target, planId })),
        });
      }
    }
    await tx.trainingPlan.update({ where: { id: planId }, data });
  });

  return { plan: await loadOwnedPlan(userId, planId), warnings };
}

/**
 * Активация: в периоде остаётся один активный план, а опции прогрессии плана
 * применяются к периоду с записью в аудит.
 */
export async function activatePlan(userId: string, planId: number) {
  const plan = await loadOwnedPlan(userId, planId);
  if (plan.status === "ACTIVE") {
    return { plan, warnings: ["План уже активен"] };
  }
  if (plan.status === "ARCHIVED") {
    throw new Error("Архивный план нельзя активировать");
  }

  const period = await prisma.trainingPeriod.findFirst({
    where: { id: plan.periodId, userId },
    select: { id: true, isCurrent: true },
  });
  if (!period?.isCurrent) {
    throw new Error("Период плана закрыт — активировать план нельзя");
  }

  const warnings: string[] = [];

  const others = await prisma.trainingPlan.findMany({
    where: { userId, periodId: plan.periodId, status: "ACTIVE", id: { not: planId } },
    select: { id: true },
  });
  if (others.length > 0) {
    warnings.push(
      `В архив ушли ранее активные планы: ${others.map((o) => `#${o.id}`).join(", ")}`,
    );
  }

  const opts = plan.progressionOpts as Partial<ProgressionStrategySimpleOptsType> | null;
  let optsChange: { before: unknown; after: unknown; fields: string[] } | null = null;

  await prisma.$transaction(async (tx) => {
    await tx.trainingPlan.updateMany({
      where: { userId, periodId: plan.periodId, status: "ACTIVE", id: { not: planId } },
      data: { status: "ARCHIVED" },
    });

    if (opts && Object.keys(opts).length > 0) {
      const current = await tx.progressionStrategySimpleOpts.findFirst({
        where: { trainingPeriodId: plan.periodId },
      });
      if (!current) {
        throw new Error("У периода нет опций прогрессии");
      }
      const before = pickOnlyOptsFromItem(current);
      const after = pickOnlyOptsFromItem({ ...current, ...(opts ?? {}) });
      const fields = Object.keys(after).filter(
        (key) =>
          (before as Record<string, unknown>)[key] !==
          (after as Record<string, unknown>)[key],
      );
      if (fields.length > 0) {
        await tx.progressionStrategySimpleOpts.update({
          where: { id: current.id },
          data: after,
        });
        await tx.planProgressionOptsChange.create({
          data: {
            planId,
            periodId: plan.periodId,
            before: before as Prisma.InputJsonValue,
            after: after as Prisma.InputJsonValue,
          },
        });
        optsChange = { before, after, fields };
      }
    }

    await tx.trainingPlan.update({
      where: { id: planId },
      data: { status: "ACTIVE" },
    });
  });

  if (optsChange) {
    const change = optsChange as { fields: string[] };
    warnings.push(
      `План изменил опции прогрессии периода: ${change.fields.join(", ")}`,
    );
  }

  return { plan: await loadOwnedPlan(userId, planId), warnings };
}

export async function archivePlan(userId: string, planId: number) {
  await loadOwnedPlan(userId, planId);
  await prisma.trainingPlan.update({
    where: { id: planId },
    data: { status: "ARCHIVED" },
  });
  return { plan: await loadOwnedPlan(userId, planId), warnings: [] };
}

/** Замена набора шаблонов: шаблоны с тем же именем обновляются, остальные удаляются. */
export async function setPlanTemplates(
  userId: string,
  planId: number,
  templates: PlanTemplateInput[],
) {
  const plan = await loadOwnedPlan(userId, planId);
  if (plan.status === "ARCHIVED") {
    throw new Error("Архивный план нельзя менять");
  }
  if (templates.length === 0) {
    throw new Error("Нужен хотя бы один шаблон тренировки");
  }

  const names = templates.map((template) => template.name.trim());
  if (new Set(names).size !== names.length) {
    throw new Error("Имена шаблонов должны быть уникальны");
  }
  for (const template of templates) {
    const actionIds = template.exercises.map((exercise) => exercise.actionId);
    if (new Set(actionIds).size !== actionIds.length) {
      throw new Error(`В шаблоне «${template.name}» упражнение повторяется`);
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.planTemplate.deleteMany({
      where: { planId, name: { notIn: names } },
    });

    for (const template of templates) {
      const existing = await tx.planTemplate.findFirst({
        where: { planId, name: template.name.trim() },
        select: { id: true },
      });
      const templateId = existing
        ? (
            await tx.planTemplate.update({
              where: { id: existing.id },
              data: { focus: template.focus ?? null },
              select: { id: true },
            })
          ).id
        : (
            await tx.planTemplate.create({
              data: { planId, name: template.name.trim(), focus: template.focus ?? null },
              select: { id: true },
            })
          ).id;

      await tx.planTemplateExercise.deleteMany({ where: { templateId } });
      if (template.exercises.length > 0) {
        await tx.planTemplateExercise.createMany({
          data: template.exercises.map((exercise, index) => ({
            templateId,
            actionId: exercise.actionId,
            purpose: exercise.purpose,
            priority: exercise.priority ?? index,
          })),
        });
      }
    }
  });

  const warnings: string[] = [];
  if (plan.Slots.some((slot) => slot.status === "PLANNED")) {
    warnings.push(
      "Состав шаблонов изменён — пересобери расписание через generate_plan_slots",
    );
  }

  return { plan: await loadOwnedPlan(userId, planId), warnings };
}

/**
 * Раскладка слотов на весь период по шаблонам, дням и времени. Перезаписываются
 * только слоты со статусом PLANNED: материализованные и пропущенные сохраняются.
 */
export async function generatePlanSlots(userId: string, planId: number) {
  const plan = await loadOwnedPlan(userId, planId);
  if (plan.status === "ARCHIVED") {
    throw new Error("Архивный план нельзя менять");
  }

  const templateIds = plan.Templates.map((template) => template.id);
  const warnings: string[] = [];
  if (templateIds.length === 0) {
    warnings.push("У плана нет шаблонов — слоты созданы без привязки к тренировке");
  }

  const scheduled = buildSchedule(
    {
      startDate: plan.startDate,
      durationWeeks: plan.durationWeeks,
      trainingsPerWeek: plan.trainingsPerWeek,
      preferredDays: plan.preferredDays,
      preferredTime: plan.preferredTime,
    },
    templateIds,
  );

  const today = startOfUtcDay(new Date());
  const future = scheduled.filter((slot) => slot.plannedTo >= today);
  const dropped = scheduled.length - future.length;
  if (dropped > 0) {
    warnings.push(`Слоты в прошлом не созданы: ${dropped}`);
  }

  const endDate = future.length
    ? extendEndDate(plan.endDate, future[future.length - 1].plannedTo)
    : { endDate: plan.endDate, extendedDays: 0 };

  await prisma.$transaction(async (tx) => {
    await tx.planSlot.deleteMany({ where: { planId, status: "PLANNED" } });
    if (future.length > 0) {
      await tx.planSlot.createMany({
        data: future.map((slot) => ({
          planId,
          templateId: slot.templateId,
          plannedTo: slot.plannedTo,
        })),
      });
    }
    if (endDate.extendedDays > 0) {
      await tx.trainingPlan.update({
        where: { id: planId },
        data: { endDate: endDate.endDate },
      });
    }
  });

  return {
    plan: await loadOwnedPlan(userId, planId),
    created: future.length,
    warnings,
  };
}

export async function updatePlanSlot(
  userId: string,
  planId: number,
  slotId: number,
  patch: {
    plannedTo?: Date;
    status?: "PLANNED" | "SKIPPED";
    shiftTail?: boolean;
    note?: string | null;
  },
) {
  const plan = await loadOwnedPlan(userId, planId);
  const slot = plan.Slots.find((item) => item.id === slotId);
  if (!slot) throw new Error("Слот не найден");

  const warnings: string[] = [];

  if (patch.status === "SKIPPED" && slot.status === "MATERIALIZED") {
    throw new Error(
      "Слот уже материализован — сначала удали тренировку, потом отмечай пропуск",
    );
  }

  if (patch.plannedTo) {
    if (patch.plannedTo < startOfUtcDay(new Date())) {
      throw new Error("Слот нельзя перенести в прошлое");
    }
    if (slot.status === "MATERIALIZED" && slot.Training) {
      if (slot.Training.startedAt || slot.Training.completedAt) {
        throw new Error("Тренировка уже начата — перенос невозможен");
      }
      await prisma.training.update({
        where: { id: slot.Training.id },
        data: { plannedTo: patch.plannedTo },
      });
      await scoreTrainingTime(slot.Training.id);
    }

    const { moves, deltaDays } = planSlotMove(
      plan.Slots.map((item) => ({
        id: item.id,
        plannedTo: item.plannedTo,
        status: item.status,
      })),
      slotId,
      patch.plannedTo,
      patch.shiftTail ?? true,
    );

    await prisma.$transaction(async (tx) => {
      for (const move of moves) {
        await tx.planSlot.update({
          where: { id: move.id },
          data: { plannedTo: move.plannedTo, movedFrom: move.movedFrom },
        });
      }
    });

    const maxPlannedTo = moves.reduce(
      (max, move) => (move.plannedTo > max ? move.plannedTo : max),
      patch.plannedTo,
    );
    const extension = extendEndDate(plan.endDate, maxPlannedTo);
    if (extension.extendedDays > 0) {
      await prisma.trainingPlan.update({
        where: { id: planId },
        data: { endDate: extension.endDate },
      });
      warnings.push(
        `План продлён на ${extension.extendedDays} дн. — хвост расписания уехал за прежний конец`,
      );
    }
    if (deltaDays !== 0 && (patch.shiftTail ?? true)) {
      warnings.push(`Сдвинуто слотов вместе с перенесённым: ${moves.length - 1}`);
    }
  }

  if (patch.status || patch.note !== undefined) {
    await prisma.planSlot.update({
      where: { id: slotId },
      data: {
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.note !== undefined ? { note: patch.note } : {}),
      },
    });
  }

  return { plan: await loadOwnedPlan(userId, planId), warnings };
}

/**
 * Материализация слотов: тренировка создаётся в периоде плана, состав берётся из
 * шаблона, а подходы — из актуальной прогрессии на момент создания.
 */
export async function materializePlanSlots(
  userId: string,
  planId: number,
  window: { from?: Date; to?: Date } = {},
): Promise<MaterializeResult> {
  const plan = await loadOwnedPlan(userId, planId);
  if (plan.status !== "ACTIVE") {
    throw new Error("Материализовать слоты можно только у активного плана");
  }

  const period = await prisma.trainingPeriod.findFirst({
    where: { id: plan.periodId, userId },
    select: { id: true, isCurrent: true },
  });
  if (!period?.isCurrent) {
    throw new Error("Период плана закрыт — материализация невозможна");
  }

  const equipment = await prisma.equipment.findFirst({
    where: { userId, isDefault: true },
    select: { id: true, name: true },
  });
  if (!equipment) {
    throw new Error("У пользователя нет набора оборудования по умолчанию");
  }

  const from = window.from ?? startOfUtcDay(new Date());
  const to = window.to ?? plan.endDate;

  const slots = plan.Slots.filter(
    (slot) =>
      slot.status === "PLANNED" &&
      slot.plannedTo >= from &&
      slot.plannedTo <= to,
  );

  const created: MaterializeResult["created"] = [];
  const skipped: MaterializeResult["skipped"] = [];
  const warnings: string[] = [];

  for (const slot of slots) {
    if (slot.plannedTo < new Date()) {
      skipped.push({
        slotId: slot.id,
        plannedTo: slot.plannedTo,
        reason: "дата слота уже прошла",
      });
      continue;
    }
    const template = plan.Templates.find((item) => item.id === slot.templateId);
    if (!template || template.Exercises.length === 0) {
      skipped.push({
        slotId: slot.id,
        plannedTo: slot.plannedTo,
        reason: "у слота нет шаблона с упражнениями",
      });
      continue;
    }

    const result = await prisma.$transaction(async (tx) => {
      const training = await tx.training.create({
        data: {
          plannedTo: slot.plannedTo,
          userId,
          periodId: plan.periodId,
          equipmentId: equipment.id,
        },
        select: { id: true },
      });

      const exerciseIds: number[] = [];
      for (const exercise of template.Exercises) {
        const created = await createExercise(
          training.id,
          exercise.actionId,
          exercise.purpose,
          userId,
          tx,
        );
        exerciseIds.push(created.id);
      }

      const difficultyScore = await recomputeTraining(
        tx,
        training.id,
        exerciseIds,
      );

      await tx.planSlot.update({
        where: { id: slot.id },
        data: { status: "MATERIALIZED", trainingId: training.id },
      });

      return { trainingId: training.id, difficultyScore };
    });

    await ensureWarmUp(result.trainingId);
    await scoreTrainingTime(result.trainingId);

    created.push({
      slotId: slot.id,
      trainingId: result.trainingId,
      plannedTo: slot.plannedTo,
      difficultyScore: result.difficultyScore,
    });
  }

  if (skipped.length > 0) {
    warnings.push(`Пропущено слотов: ${skipped.length}`);
  }

  return { created, skipped, warnings };
}
