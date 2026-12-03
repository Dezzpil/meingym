import type { Approach, ApproachesGroup, Purpose } from "@prisma/client";
import type { PrismaTransactionClient } from "@/tools/types";
import type { SetsStats } from "@/core/types";
import {
  createApproachGroupWithStats,
  type ApproachData,
} from "@/core/approaches";

/**
 * Группа подходов играет две роли сразу: «текущий план упражнения по цели»
 * (`Action{Mass,Strength,Loss}.currentApproachGroupId`) и «план конкретной
 * тренировки» (`TrainingExercise.approachGroupId`). Если обе роли указывают на
 * одну строку, правка плана в одной тренировке меняет план в другой, а удаление
 * подхода каскадом сносит выполненные записи.
 *
 * Поэтому здесь: снимок при создании упражнения и замена группы целиком при
 * правке — ни одна строка `Approach` не удаляется.
 */

export type ApproachSnapshot = Pick<
  Approach,
  "priority" | "weight" | "count" | "isBoost"
>;

export type ExecutionState = {
  executedAt: Date | null;
  liftedCount: number;
  liftedWeight: number;
  isPassed: boolean;
};

/** Заготовка подхода: ничего не поднято, не отмечено выполненным и не пропущено. */
export function isPlaceholderExecution(execution: ExecutionState): boolean {
  return (
    execution.executedAt === null &&
    execution.liftedCount === 0 &&
    execution.liftedWeight === 0 &&
    !execution.isPassed
  );
}

/** Есть ли по упражнению подходы, которые несут данные. */
export function hasDataBearingExecution(
  executions: ExecutionState[],
): boolean {
  return executions.some((execution) => !isPlaceholderExecution(execution));
}

export function toApproachData(
  approaches: ApproachSnapshot[],
): ApproachData[] {
  return approaches.map((approach) => ({
    priority: approach.priority,
    weight: approach.weight,
    count: approach.count,
    isBoost: approach.isBoost,
  }));
}

/**
 * Снимок группы подходов: новая строка с теми же подходами и той же статистикой.
 * Статистика копируется, а не пересчитывается — план остаётся ровно тем, что
 * видел пользователь, и не появляется новой зависимости от свежей записи веса.
 */
export async function cloneApproachGroup(
  tx: PrismaTransactionClient,
  source: ApproachesGroup & { Approaches: ApproachSnapshot[] },
): Promise<ApproachesGroup> {
  const approaches = toApproachData(source.Approaches);
  return tx.approachesGroup.create({
    data: {
      count: source.count,
      sum: source.sum,
      mean: source.mean,
      max: source.max,
      countTotal: source.countTotal,
      countMean: source.countMean,
      Approaches: approaches.length
        ? { createMany: { data: approaches } }
        : undefined,
      actionId: source.actionId,
      userId: source.userId,
    },
  });
}

export type ReplaceApproachGroupInput = {
  trainingId: number;
  groupId: number;
  approaches: ApproachData[];
  stats: SetsStats;
};

export type ReplaceApproachGroupResult =
  | { ok: true; newGroupId: number; exerciseIds: number[]; published: boolean }
  | { ok: false; error: string };

async function publishIfCurrent(
  tx: PrismaTransactionClient,
  purpose: Purpose,
  purposeId: number,
  replacedGroupId: number,
  newGroupId: number,
): Promise<number> {
  const where = { id: purposeId, currentApproachGroupId: replacedGroupId };
  const data = { currentApproachGroupId: newGroupId };
  switch (purpose) {
    case "MASS":
      return (await tx.actionMass.updateMany({ where, data })).count;
    case "STRENGTH":
      return (await tx.actionStrength.updateMany({ where, data })).count;
    case "LOSS":
      return (await tx.actionLoss.updateMany({ where, data })).count;
    default:
      return 0;
  }
}

/**
 * Заменить план подходов у упражнений тренировки: создать новую группу и
 * переподставить её, не трогая старую. Выполненные подходы не трогаются —
 * если они есть, правка отклоняется.
 *
 * Новая группа публикуется как текущая только тогда, когда заменяемая группа
 * и была текущей: иначе прогрессия уже выпустила более свежий план и правка
 * старой тренировки не должна его затирать.
 */
export async function replaceTrainingApproachGroup(
  tx: PrismaTransactionClient,
  input: ReplaceApproachGroupInput,
): Promise<ReplaceApproachGroupResult> {
  const training = await tx.training.findUnique({
    where: { id: input.trainingId },
    select: { id: true, userId: true, startedAt: true, completedAt: true },
  });
  if (!training) {
    return { ok: false, error: "Тренировка не найдена" };
  }
  if (training.startedAt || training.completedAt) {
    return {
      ok: false,
      error: "Тренировка уже начата — план подходов не меняется",
    };
  }

  const exercises = await tx.trainingExercise.findMany({
    where: { trainingId: input.trainingId, approachGroupId: input.groupId },
    select: { id: true, purpose: true, purposeId: true },
  });
  if (exercises.length === 0) {
    return {
      ok: false,
      error: "В тренировке нет упражнения с этой группой подходов",
    };
  }
  const exerciseIds = exercises.map((exercise) => exercise.id);

  const executions = await tx.trainingExerciseExecution.findMany({
    where: { exerciseId: { in: exerciseIds } },
    select: {
      executedAt: true,
      liftedCount: true,
      liftedWeight: true,
      isPassed: true,
    },
  });
  if (hasDataBearingExecution(executions)) {
    return {
      ok: false,
      error: "По упражнению уже есть выполненные подходы — план не меняется",
    };
  }

  const source = await tx.approachesGroup.findUnique({
    where: { id: input.groupId },
    select: { id: true, actionId: true },
  });
  if (!source) {
    return { ok: false, error: "Группа подходов не найдена" };
  }

  const newGroup = await createApproachGroupWithStats(
    tx,
    input.approaches,
    input.stats,
    source.actionId,
    training.userId,
  );

  await tx.trainingExercise.updateMany({
    where: { id: { in: exerciseIds } },
    data: { approachGroupId: newGroup.id },
  });

  // заготовки удаляем, чтобы страница выполнения собрала их из новой группы
  await tx.trainingExerciseExecution.deleteMany({
    where: {
      exerciseId: { in: exerciseIds },
      executedAt: null,
      liftedCount: 0,
      liftedWeight: 0,
      isPassed: false,
    },
  });

  let published = false;
  const handled = new Set<string>();
  for (const exercise of exercises) {
    const key = `${exercise.purpose}:${exercise.purposeId}`;
    if (handled.has(key)) continue;
    handled.add(key);
    const updated = await publishIfCurrent(
      tx,
      exercise.purpose,
      exercise.purposeId,
      input.groupId,
      newGroup.id,
    );
    if (updated > 0) published = true;
  }

  return { ok: true, newGroupId: newGroup.id, exerciseIds, published };
}
