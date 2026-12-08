import type {
  ActionRequire,
  PersonalRecordType,
  PlanSlotStatus,
  PlanStatus,
  PlanTargetDirection,
  PlanTargetKind,
  Purpose,
} from "@prisma/client";
import { prisma } from "@/tools/db";
import type { SetData } from "@/core/types";
import { computeAdherence } from "@/core/detectors/adherence";
import {
  detectScorePlateau,
  type PlateauVerdict,
} from "@/core/detectors/plateau";
import { findRecoveryConflicts } from "@/core/detectors/recovery";
import { isBurnoutRisk } from "@/core/burnout";
import { findUnderLoadedMuscles } from "@/core/soreness";
import { buildPlanSignals, type PlanSignal } from "@/core/planSignals";
import { evaluateTarget } from "@/core/planProgress";
import { startOfUtcDay } from "@/core/planSchedule";
import { previewTraining, type PreviewExerciseInput } from "@/core/simulation";
import {
  validatePlanAgainstEquipment,
  type EquipmentRigConstraint,
  type PlanExercise,
} from "@/core/equipmentConstraints";

/**
 * Обзор плана тренировок: факт против ожидания по таргетам, состояния слотов,
 * статистика выполнения и сигналы. Всё только на чтение — БД не меняется.
 *
 * Формулы не дублируются: прогресс считает `planProgress`, сигналы собирает
 * `planSignals`, приверженность — `detectors/adherence`, плато — `detectors/plateau`,
 * конфликты восстановления — `detectors/recovery`, выгорание — `burnout`.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Окно baseline для «лучшего результата» до старта плана. */
const BASELINE_BEST_DAYS = 90;
/** Окно baseline для приверженности до старта плана. */
const BASELINE_ADHERENCE_WEEKS = 12;
/** Окно baseline для нагрузки по группе до старта плана. */
const BASELINE_MUSCLE_LOAD_WEEKS = 4;
/** Сколько последних точек score берём для вердикта о плато. */
const PLATEAU_POINTS_LIMIT = 40;

export type PlanTargetRef = {
  kind: PlanTargetKind;
  actionId?: number | null;
  purpose?: Purpose | null;
  muscleGroupId?: number | null;
  recordType?: PersonalRecordType | null;
};

/** Единица измерения по виду таргета. */
export function targetUnit(target: PlanTargetRef): string {
  switch (target.kind) {
    case "EXERCISE_RESULT":
      return "кг";
    case "EXERCISE_SCORE":
      return "score";
    case "BODY_WEIGHT":
      return "кг";
    case "ADHERENCE":
      return "%";
    case "MUSCLE_LOAD":
      return "ед./нед";
    case "RECORD":
      return target.recordType === "MAX_VOLUME" ? "кг×повт" : "кг";
    case "TRAINING_COUNT":
      return "тренировок";
    default:
      return "";
  }
}

/** Prisma отдаёт Decimal объектом — наружу приводим к number. */
function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function uniqueIds(values: (number | null | undefined)[]): number[] {
  return Array.from(
    new Set(values.filter((value): value is number => typeof value === "number")),
  );
}

/**
 * Фактическое значение таргета в окне [from, to]; null — данных нет.
 *
 * Окно относится к дате тренировки: для результата и рекорда это `completedAt`,
 * для нагрузки и приверженности — `plannedTo`. Приверженность считается на момент
 * `to`: именно он отсекает тренировки, исход которых ещё не известен.
 */
export async function measureTarget(
  userId: string,
  target: PlanTargetRef,
  from: Date,
  to: Date,
): Promise<number | null> {
  switch (target.kind) {
    case "EXERCISE_RESULT": {
      if (!target.actionId) return null;
      const result = await prisma.trainingExerciseExecution.aggregate({
        _max: { liftedWeight: true },
        where: {
          liftedCount: { gt: 0 },
          Exercise: {
            actionId: target.actionId,
            ...(target.purpose ? { purpose: target.purpose } : {}),
            Training: {
              userId,
              completedAt: { gte: from, lte: to },
            },
          },
        },
      });
      return result._max.liftedWeight ?? null;
    }

    case "EXERCISE_SCORE": {
      if (!target.actionId) return null;
      const row = await prisma.trainingExerciseScore.findFirst({
        where: {
          userId,
          actionId: target.actionId,
          ...(target.purpose ? { purpose: target.purpose } : {}),
          createdAt: { gte: from, lte: to },
        },
        orderBy: { createdAt: "desc" },
        select: { score: true },
      });
      return row?.score ?? null;
    }

    case "BODY_WEIGHT": {
      const row = await prisma.weight.findFirst({
        where: { userId, createdAt: { gte: from, lte: to } },
        orderBy: { createdAt: "desc" },
        select: { value: true },
      });
      return row?.value ?? null;
    }

    case "ADHERENCE": {
      const trainings = await prisma.training.findMany({
        where: { userId, plannedTo: { gte: from, lte: to } },
        select: {
          id: true,
          plannedTo: true,
          startedAt: true,
          completedAt: true,
        },
      });
      return computeAdherence(trainings, to).adherencePercent;
    }

    case "MUSCLE_LOAD": {
      if (!target.muscleGroupId) return null;
      const result = await prisma.trainingMuscleLoad.aggregate({
        _sum: { executedLoad: true },
        _count: true,
        where: {
          userId,
          muscleGroupId: target.muscleGroupId,
          Training: { plannedTo: { gte: from, lte: to } },
        },
      });
      if (result._count === 0) return null;
      const weeks = Math.max(1, (to.getTime() - from.getTime()) / WEEK_MS);
      return (result._sum.executedLoad ?? 0) / weeks;
    }

    case "RECORD": {
      if (!target.actionId) return null;
      const result = await prisma.personalRecord.aggregate({
        _max: { value: true },
        where: {
          userId,
          actionId: target.actionId,
          ...(target.purpose ? { purpose: target.purpose } : {}),
          ...(target.recordType ? { type: target.recordType } : {}),
          achievedAt: { gte: from, lte: to },
        },
      });
      return result._max.value ?? null;
    }

    case "TRAINING_COUNT": {
      return prisma.training.count({
        where: { userId, completedAt: { gte: from, lte: to } },
      });
    }

    default:
      return null;
  }
}

/** Baseline таргета на момент старта плана (для линейного ожидания). */
export async function measureBaseline(
  userId: string,
  target: PlanTargetRef,
  planStart: Date,
): Promise<number> {
  switch (target.kind) {
    case "TRAINING_COUNT":
      return 0;

    case "EXERCISE_RESULT":
    case "RECORD": {
      const from = new Date(planStart.getTime() - BASELINE_BEST_DAYS * DAY_MS);
      return (await measureTarget(userId, target, from, planStart)) ?? 0;
    }

    case "EXERCISE_SCORE":
    case "BODY_WEIGHT": {
      // «последнее значение до старта плана» — без нижней границы окна
      return (await measureTarget(userId, target, new Date(0), planStart)) ?? 0;
    }

    case "ADHERENCE": {
      const from = new Date(
        planStart.getTime() - BASELINE_ADHERENCE_WEEKS * WEEK_MS,
      );
      return (await measureTarget(userId, target, from, planStart)) ?? 0;
    }

    case "MUSCLE_LOAD": {
      const from = new Date(
        planStart.getTime() - BASELINE_MUSCLE_LOAD_WEEKS * WEEK_MS,
      );
      return (await measureTarget(userId, target, from, planStart)) ?? 0;
    }

    default:
      return 0;
  }
}

export type PlanSlotState = "done" | "active" | "planned" | "missed" | "skipped";

export type PlanReviewSlot = {
  id: number;
  plannedTo: Date;
  movedFrom: Date | null;
  status: PlanSlotStatus;
  state: PlanSlotState;
  templateId: number | null;
  templateName: string | null;
  trainingId: number | null;
  note: string | null;
};

export type PlanReviewTarget = {
  id: number;
  kind: PlanTargetKind;
  label: string;        // человекочитаемое имя цели, например «Жим лёжа — вес» или «Вес тела»
  unit: string;
  baselineValue: number;
  targetValue: number;
  direction: PlanTargetDirection;
  fact: number | null;
  expected: number;
  progress: number | null;
  weekIndex: number;
  status: "achieved" | "on_track" | "ahead" | "behind" | "no_data";
};

export type PlanReview = {
  plan: {
    id: number;
    periodId: number;
    goalText: string;
    status: PlanStatus;
    durationWeeks: number;
    startDate: Date;
    endDate: Date;
    trainingsPerWeek: number;
    preferredDays: number[];
    preferredTime: string | null;
  };
  targets: PlanReviewTarget[];
  slots: PlanReviewSlot[];
  stats: {
    total: number;
    completed: number;
    active: number;
    planned: number;
    missed: number;
    skipped: number;
    moved: number;
    adherenceRate: number | null;   // доля выполненных среди слотов с известным исходом
  };
  signals: PlanSignal[];
  optsChanges: { changedAt: Date; before: unknown; after: unknown }[];
};

export type PlanReviewStats = PlanReview["stats"];

/** Минимум полей слота, по которым выводится состояние. */
export type SlotStateInput = {
  status: PlanSlotStatus;
  plannedTo: Date;
  training: { startedAt: Date | null; completedAt: Date | null } | null;
};

/**
 * Состояние слота. Явный пропуск важнее всего остального; дальше состояние
 * выводится из связанной тренировки, а неявный пропуск — из даты слота.
 *
 * `todayStart` — начало текущих суток в UTC: слот сегодняшним днём без тренировки
 * ещё не пропущен.
 */
export function resolveSlotState(
  slot: SlotStateInput,
  todayStart: Date,
): PlanSlotState {
  if (slot.status === "SKIPPED") return "skipped";

  const training = slot.training;
  if (training) {
    if (training.completedAt) return "done";
    if (training.startedAt) return "active";
    return "planned";
  }

  return slot.plannedTo.getTime() < todayStart.getTime() ? "missed" : "planned";
}

/** Счётчики по состояниям слотов и доля выполнения среди слотов с известным исходом. */
export function computeSlotStats(
  slots: { state: PlanSlotState; movedFrom: Date | null }[],
): PlanReviewStats {
  const stats: PlanReviewStats = {
    total: slots.length,
    completed: 0,
    active: 0,
    planned: 0,
    missed: 0,
    skipped: 0,
    moved: 0,
    adherenceRate: null,
  };

  for (const slot of slots) {
    if (slot.movedFrom) stats.moved += 1;
    switch (slot.state) {
      case "done":
        stats.completed += 1;
        break;
      case "active":
        stats.active += 1;
        break;
      case "planned":
        stats.planned += 1;
        break;
      case "missed":
        stats.missed += 1;
        break;
      case "skipped":
        stats.skipped += 1;
        break;
    }
  }

  const decided = stats.completed + stats.missed + stats.skipped;
  stats.adherenceRate = decided > 0 ? stats.completed / decided : null;
  return stats;
}

type TargetNames = {
  actions: Map<number, string>;
  groups: Map<number, string>;
};

async function loadTargetNames(
  targets: { actionId: number | null; muscleGroupId: number | null }[],
): Promise<TargetNames> {
  const actionIds = uniqueIds(targets.map((target) => target.actionId));
  const groupIds = uniqueIds(targets.map((target) => target.muscleGroupId));

  const [actions, groups] = await Promise.all([
    actionIds.length
      ? prisma.action.findMany({
          where: { id: { in: actionIds } },
          select: { id: true, title: true, alias: true },
        })
      : Promise.resolve(
          [] as { id: number; title: string; alias: string | null }[],
        ),
    groupIds.length
      ? prisma.muscleGroup.findMany({
          where: { id: { in: groupIds } },
          select: { id: true, title: true },
        })
      : Promise.resolve([] as { id: number; title: string }[]),
  ]);

  return {
    actions: new Map(
      actions.map(
        (action): [number, string] => [action.id, action.alias || action.title],
      ),
    ),
    groups: new Map(
      groups.map((group): [number, string] => [group.id, group.title]),
    ),
  };
}

function actionName(names: TargetNames, actionId: number | null | undefined): string {
  if (!actionId) return "Упражнение";
  return names.actions.get(actionId) ?? `Упражнение #${actionId}`;
}

function groupName(
  names: TargetNames,
  muscleGroupId: number | null | undefined,
): string {
  if (!muscleGroupId) return "Группа мышц";
  return names.groups.get(muscleGroupId) ?? `Группа #${muscleGroupId}`;
}

/** Человекочитаемое имя цели: «Жим лёжа — вес», «Вес тела» и т.п. */
function targetLabel(target: PlanTargetRef, names: TargetNames): string {
  switch (target.kind) {
    case "EXERCISE_RESULT":
      return `${actionName(names, target.actionId)} — вес`;
    case "EXERCISE_SCORE":
      return `${actionName(names, target.actionId)} — score`;
    case "BODY_WEIGHT":
      return "Вес тела";
    case "ADHERENCE":
      return "Приверженность плану";
    case "MUSCLE_LOAD":
      return `${groupName(names, target.muscleGroupId)} — нагрузка`;
    case "RECORD":
      return target.recordType === "MAX_VOLUME"
        ? `${actionName(names, target.actionId)} — рекорд тоннажа`
        : `${actionName(names, target.actionId)} — рекорд веса`;
    case "TRAINING_COUNT":
      return "Количество тренировок";
    default:
      return "Цель";
  }
}

/** Сбой одного сигнала не должен ронять весь обзор: отдаём значение по умолчанию. */
async function safe<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    console.error("Не удалось посчитать сигнал плана", error);
    return fallback;
  }
}

/**
 * Вердикт о плато по score целевых упражнений. Худший вердикт побеждает:
 * регресс важнее плато, плато важнее роста. Если целевых упражнений нет или
 * данных слишком мало — null.
 */
async function resolvePlateauVerdict(
  userId: string,
  targets: { kind: PlanTargetKind; actionId: number | null; purpose: Purpose | null }[],
  from: Date,
  to: Date,
): Promise<PlateauVerdict | null> {
  const keys = new Map<string, { actionId: number; purpose: Purpose | null }>();
  for (const target of targets) {
    if (!target.actionId) continue;
    if (
      target.kind !== "EXERCISE_RESULT" &&
      target.kind !== "EXERCISE_SCORE" &&
      target.kind !== "RECORD"
    ) {
      continue;
    }
    keys.set(`${target.actionId}:${target.purpose ?? ""}`, {
      actionId: target.actionId,
      purpose: target.purpose,
    });
  }
  if (keys.size === 0) return null;

  const verdicts: PlateauVerdict[] = [];
  for (const { actionId, purpose } of keys.values()) {
    const points = await prisma.trainingExerciseScore.findMany({
      where: {
        userId,
        actionId,
        ...(purpose ? { purpose } : {}),
        createdAt: { gte: from, lte: to },
      },
      orderBy: { createdAt: "desc" },
      take: PLATEAU_POINTS_LIMIT,
      select: { id: true, createdAt: true, score: true },
    });
    const { verdict } = detectScorePlateau(points);
    if (verdict !== "insufficient_data") verdicts.push(verdict);
  }

  if (verdicts.length === 0) return null;
  if (verdicts.includes("regression")) return "regression";
  if (verdicts.includes("plateau")) return "plateau";
  return "growth";
}

/** Конфликты восстановления по тренировкам плана. */
async function countRecoveryConflicts(
  userId: string,
  slots: { Training: { id: number; plannedTo: Date } | null }[],
): Promise<number> {
  const trainings = slots
    .filter((slot) => slot.Training !== null)
    .map((slot) => ({ id: slot.Training!.id, plannedTo: slot.Training!.plannedTo }));
  if (trainings.length < 2) return 0;

  const loads = await prisma.trainingMuscleLoad.findMany({
    where: { userId, trainingId: { in: trainings.map((training) => training.id) } },
    select: { trainingId: true, muscleGroupId: true },
  });

  return findRecoveryConflicts(trainings, loads).length;
}

/** Риск выгорания: хотя бы один чекап за период плана с баллом выше порога. */
async function hasBurnoutRisk(
  userId: string,
  from: Date,
  to: Date,
): Promise<boolean> {
  const checkups = await prisma.checkup.findMany({
    where: { userId, Training: { plannedTo: { gte: from, lte: to } } },
    select: { burnoutScore: true },
  });

  return checkups.some(
    (checkup) =>
      checkup.burnoutScore !== null && isBurnoutRisk(checkup.burnoutScore),
  );
}

/** Названия недогруженных групп мышц; нет данных о крепатуре — пустой массив. */
async function loadUnderloadedGroups(userId: string): Promise<string[]> {
  const { muscles } = await findUnderLoadedMuscles(userId, 0);
  return Array.from(new Set(muscles.map((muscle) => muscle.groupTitle)));
}

export async function computePlanReview(
  userId: string,
  planId: number,
  now: Date = new Date(),
): Promise<PlanReview> {
  const plan = await prisma.trainingPlan.findFirst({
    where: { id: planId, userId },
    include: {
      Targets: { orderBy: { id: "asc" } },
      Slots: {
        orderBy: { plannedTo: "asc" },
        include: {
          Template: { select: { id: true, name: true } },
          Training: {
            select: {
              id: true,
              plannedTo: true,
              startedAt: true,
              completedAt: true,
            },
          },
        },
      },
      OptsChanges: { orderBy: { changedAt: "desc" } },
    },
  });
  if (!plan) throw new Error("План не найден");

  const todayStart = startOfUtcDay(now);

  const slots: PlanReviewSlot[] = plan.Slots.map((slot) => ({
    id: slot.id,
    plannedTo: slot.plannedTo,
    movedFrom: slot.movedFrom,
    status: slot.status,
    state: resolveSlotState(
      { status: slot.status, plannedTo: slot.plannedTo, training: slot.Training },
      todayStart,
    ),
    templateId: slot.templateId,
    templateName: slot.Template?.name ?? null,
    trainingId: slot.trainingId,
    note: slot.note,
  }));

  const stats = computeSlotStats(slots);

  const names = await loadTargetNames(plan.Targets);

  const targets: PlanReviewTarget[] = await Promise.all(
    plan.Targets.map(async (row) => {
      const ref: PlanTargetRef = {
        kind: row.kind,
        actionId: row.actionId,
        purpose: row.purpose,
        muscleGroupId: row.muscleGroupId,
        recordType: row.recordType,
      };
      const fact = await measureTarget(userId, ref, plan.startDate, now);
      const progress = evaluateTarget(
        {
          kind: row.kind,
          baselineValue: row.baselineValue,
          targetValue: row.targetValue,
          direction: row.direction,
        },
        {
          startDate: plan.startDate,
          durationWeeks: plan.durationWeeks,
          now,
          fact,
        },
      );

      return {
        id: row.id,
        kind: row.kind,
        label: targetLabel(ref, names),
        unit: row.unit || targetUnit(ref),
        baselineValue: row.baselineValue,
        targetValue: row.targetValue,
        direction: row.direction,
        fact: progress.fact,
        expected: progress.expected,
        progress: progress.progress,
        weekIndex: progress.weekIndex,
        status: progress.status,
      };
    }),
  );

  const [plateauVerdict, recoveryConflicts, burnoutRisk, underloadedGroups] =
    await Promise.all([
      safe(
        () => resolvePlateauVerdict(userId, plan.Targets, plan.startDate, now),
        null,
      ),
      safe(() => countRecoveryConflicts(userId, plan.Slots), 0),
      safe(() => hasBurnoutRisk(userId, plan.startDate, plan.endDate), false),
      safe(() => loadUnderloadedGroups(userId), [] as string[]),
    ]);

  const signals = buildPlanSignals({
    now,
    endDate: plan.endDate,
    adherenceRate: stats.adherenceRate,
    completedSlots: stats.completed,
    missedSlots: stats.missed,
    explicitlySkippedSlots: stats.skipped,
    movedSlots: stats.moved,
    targetsBehind: targets
      .filter((target) => target.status === "behind")
      .map((target) => target.label),
    plateauVerdict,
    recoveryConflicts,
    burnoutRisk,
    underloadedGroups,
  });

  return {
    plan: {
      id: plan.id,
      periodId: plan.periodId,
      goalText: plan.goalText,
      status: plan.status,
      durationWeeks: plan.durationWeeks,
      startDate: plan.startDate,
      endDate: plan.endDate,
      trainingsPerWeek: plan.trainingsPerWeek,
      preferredDays: plan.preferredDays,
      preferredTime: plan.preferredTime,
    },
    targets,
    slots,
    stats,
    signals,
    optsChanges: plan.OptsChanges.map((change) => ({
      changedAt: change.changedAt,
      before: change.before,
      after: change.after,
    })),
  };
}

export type PlanPreview = {
  planId: number;
  totalTrainings: number;
  slots: { plannedTo: Date; templateName: string | null; exercises: { actionId: number; title: string; purpose: Purpose }[] }[];
  loadByGroup: { muscleGroupId: number; title: string; plannedLoad: number }[];
  equipmentIssues: { actionId: number; title: string; issues: string[] }[];
  recoveryConflicts: number;
  timeEstimateMins: number | null;
  warnings: string[];
};

type PreviewActionInfo = {
  id: number;
  name: string;
  base: number;
  rig: PlanExercise["rig"];
  require: ActionRequire;
  isDurationBased: boolean;
  agony: { groupId: number; sizeFactor: number }[];
  synergy: { groupId: number; sizeFactor: number }[];
};

/** Текущие подходы прогрессии по (actionId, purpose) — те же, что возьмёт материализация. */
async function loadCurrentSets(
  userId: string,
  actionIds: number[],
): Promise<Map<string, SetData[]>> {
  const map = new Map<string, SetData[]>();
  if (actionIds.length === 0) return map;

  const select = {
    actionId: true,
    CurrentApproachGroup: {
      select: {
        Approaches: {
          orderBy: { priority: "asc" as const },
          select: { weight: true, count: true },
        },
      },
    },
  };

  const [mass, strength, loss] = await Promise.all([
    prisma.actionMass.findMany({ where: { userId, actionId: { in: actionIds } }, select }),
    prisma.actionStrength.findMany({ where: { userId, actionId: { in: actionIds } }, select }),
    prisma.actionLoss.findMany({ where: { userId, actionId: { in: actionIds } }, select }),
  ]);

  const put = (rows: typeof mass, purpose: Purpose) => {
    for (const row of rows) {
      map.set(
        `${row.actionId}:${purpose}`,
        row.CurrentApproachGroup.Approaches.map((approach) => ({
          weight: approach.weight,
          count: approach.count,
        })),
      );
    }
  };

  put(mass, "MASS");
  put(strength, "STRENGTH");
  put(loss, "LOSS");
  return map;
}

async function loadEquipment(userId: string): Promise<{
  name: string;
  rigs: EquipmentRigConstraint[];
  requires: ActionRequire[];
} | null> {
  const include = { Rigs: true, Requires: true } as const;
  const equipment =
    (await prisma.equipment.findFirst({
      where: { userId, isDefault: true },
      include,
    })) ??
    (await prisma.equipment.findFirst({
      where: { userId },
      orderBy: { id: "asc" },
      include,
    }));
  if (!equipment) return null;

  return {
    name: equipment.name,
    rigs: equipment.Rigs.map((rig) => ({
      type: rig.type,
      minWeight: toNumber(rig.minWeight),
      step: toNumber(rig.step),
      maxWeight: toNumber(rig.maxWeight),
    })),
    requires: equipment.Requires.map((require) => require.type),
  };
}

/**
 * Симуляция плана без записи в БД: состав слотов, плановая нагрузка по группам,
 * нарушения по оборудованию, конфликты восстановления и оценка длительности.
 */
export async function previewPlan(
  userId: string,
  planId: number,
): Promise<PlanPreview> {
  const plan = await prisma.trainingPlan.findFirst({
    where: { id: planId, userId },
    include: {
      Slots: {
        orderBy: { plannedTo: "asc" },
        include: {
          Template: {
            include: {
              Exercises: {
                orderBy: { priority: "asc" },
                select: { actionId: true, purpose: true },
              },
            },
          },
        },
      },
    },
  });
  if (!plan) throw new Error("План не найден");

  const warnings: string[] = [];
  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };

  if (plan.Slots.length === 0) {
    warn("У плана нет слотов — сначала сгенерируй расписание");
  }

  const actionIds = Array.from(
    new Set(
      plan.Slots.flatMap(
        (slot) => slot.Template?.Exercises.map((exercise) => exercise.actionId) ?? [],
      ),
    ),
  );

  const [actions, setsByKey, weight, equipment] = await Promise.all([
    actionIds.length
      ? prisma.action.findMany({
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
        })
      : Promise.resolve([]),
    loadCurrentSets(userId, actionIds),
    prisma.weight.findFirst({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: { value: true },
    }),
    loadEquipment(userId),
  ]);

  const actionById = new Map<number, PreviewActionInfo>(
    actions.map((action): [number, PreviewActionInfo] => [
      action.id,
      {
        id: action.id,
        name: action.alias || action.title,
        base: action.base,
        rig: action.rig,
        require: action.require,
        isDurationBased: action.isDurationBased,
        agony: action.MusclesAgony.map((link) => ({
          groupId: link.Muscle.groupId,
          sizeFactor: link.Muscle.sizeFactor,
        })),
        synergy: action.MusclesSynergy.map((link) => ({
          groupId: link.Muscle.groupId,
          sizeFactor: link.Muscle.sizeFactor,
        })),
      },
    ]),
  );

  if (!equipment) {
    warn("У пользователя нет ни одного набора оборудования — проверить план не удалось");
  }

  const loadAcc = new Map<number, number>();
  const slotTrainings: { id: number; plannedTo: Date }[] = [];
  const slotLoads: { trainingId: number; muscleGroupId: number }[] = [];
  const planExercises: PlanExercise[] = [];
  const seenExercises = new Set<string>();
  let timeSum = 0;
  let previewedSlots = 0;

  const slots = plan.Slots.map((slot) => {
    const template = slot.Template;
    if (!template) {
      warn("Слот без шаблона — тренировка окажется пустой");
    }

    const exercises = (template?.Exercises ?? []).map((exercise) => {
      const action = actionById.get(exercise.actionId);
      return {
        actionId: exercise.actionId,
        title: action?.name ?? `Упражнение #${exercise.actionId}`,
        purpose: exercise.purpose,
      };
    });

    const previewExercises: PreviewExerciseInput[] = [];
    for (const exercise of template?.Exercises ?? []) {
      const action = actionById.get(exercise.actionId);
      if (!action) {
        warn(
          `Упражнение #${exercise.actionId} недоступно — оно удалено, состав слота не посчитать`,
        );
        continue;
      }

      // упражнения «на длительность» всегда выполняются как LOSS — как в createExercise
      const purpose: Purpose = action.isDurationBased ? "LOSS" : exercise.purpose;
      const key = `${action.id}:${purpose}`;
      const sets = setsByKey.get(key) ?? [];

      if (!seenExercises.has(key)) {
        seenExercises.add(key);
        planExercises.push({
          actionId: action.id,
          title: action.name,
          rig: action.rig,
          require: action.require,
          isDurationBased: action.isDurationBased,
          sets,
        });
      }

      if (sets.length === 0) {
        warn(
          `Для упражнения «${action.name}» нет текущего плана подходов по цели ${purpose} — нагрузка не посчитана`,
        );
        continue;
      }

      previewExercises.push({
        actionId: action.id,
        title: action.name,
        action: {
          base: action.base,
          rig: action.rig,
          isDurationBased: action.isDurationBased,
        },
        purpose,
        sets,
        agony: action.agony,
        synergy: action.synergy,
      });
    }

    if (previewExercises.length > 0) {
      const preview = previewTraining({
        exercises: previewExercises,
        userWeight: weight?.value ?? null,
      });

      if (!preview.ok) {
        warn(preview.error);
      } else {
        previewedSlots += 1;
        timeSum += preview.timeScoreInMins;
        for (const group of preview.groupLoads) {
          loadAcc.set(
            group.groupId,
            (loadAcc.get(group.groupId) ?? 0) + group.planned,
          );
          if (group.planned > 0) {
            slotLoads.push({
              trainingId: slot.id,
              muscleGroupId: group.groupId,
            });
          }
        }
        slotTrainings.push({ id: slot.id, plannedTo: slot.plannedTo });
      }
    }

    return {
      plannedTo: slot.plannedTo,
      templateName: template?.name ?? null,
      exercises,
    };
  });

  const groupIds = Array.from(loadAcc.keys());
  const groups = groupIds.length
    ? await prisma.muscleGroup.findMany({
        where: { id: { in: groupIds } },
        orderBy: { title: "asc" },
        select: { id: true, title: true },
      })
    : [];
  const groupTitleById = new Map(groups.map((group) => [group.id, group.title]));
  const knownIds = new Set(groups.map((group) => group.id));

  const loadByGroup = [
    ...groups
      .filter((group) => loadAcc.has(group.id))
      .map((group) => ({
        muscleGroupId: group.id,
        title: group.title,
        plannedLoad: Math.round((loadAcc.get(group.id) ?? 0) * 10000) / 10000,
      })),
    ...Array.from(loadAcc.entries())
      .filter(([groupId]) => !knownIds.has(groupId))
      .map(([groupId, plannedLoad]) => ({
        muscleGroupId: groupId,
        title: `Группа #${groupId}`,
        plannedLoad: Math.round(plannedLoad * 10000) / 10000,
      })),
  ];

  const equipmentIssues: PlanPreview["equipmentIssues"] = [];
  if (equipment && planExercises.length > 0) {
    const validation = validatePlanAgainstEquipment(planExercises, {
      rigs: equipment.rigs,
      requires: equipment.requires,
    });
    const byAction = new Map<number, { actionId: number; title: string; issues: string[] }>();
    for (const violation of validation.violations) {
      const existing = byAction.get(violation.actionId);
      if (existing) {
        if (!existing.issues.includes(violation.message)) {
          existing.issues.push(violation.message);
        }
        continue;
      }
      byAction.set(violation.actionId, {
        actionId: violation.actionId,
        title: violation.title ?? `Упражнение #${violation.actionId}`,
        issues: [violation.message],
      });
    }
    equipmentIssues.push(...byAction.values());
  }

  const recoveryConflicts = findRecoveryConflicts(slotTrainings, slotLoads).length;

  return {
    planId: plan.id,
    totalTrainings: plan.Slots.length,
    slots,
    loadByGroup,
    equipmentIssues,
    recoveryConflicts,
    timeEstimateMins:
      previewedSlots > 0
        ? Math.round((timeSum / previewedSlots) * 10) / 10
        : null,
    warnings,
  };
}
