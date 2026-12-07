import moment from "moment";
import type { Training, TrainingMuscleLoad } from "@prisma/client";

/**
 * Конфликты восстановления: тренировка на ту же группу мышц раньше, чем через окно.
 *
 * Логика вынесена из `computeHeatmap` (`src/core/dynamicsPage.ts`), чтобы её можно
 * было использовать без построения heatmap. Heatmap теперь зовёт эту функцию.
 */

/** Окно восстановления по умолчанию, часов. */
export const DEFAULT_RECOVERY_WINDOW_HOURS = 72;

export type RecoveryTraining = Pick<Training, "id" | "plannedTo">;
export type RecoveryLoad = Pick<
  TrainingMuscleLoad,
  "trainingId" | "muscleGroupId"
>;

export type RecoveryConflictOptions = {
  /** Окно восстановления в часах (по умолчанию 72). */
  windowHours?: number;
};

export type RecoveryConflict = {
  /** Тренировка, которая нагрузила группу слишком рано. */
  trainingId: number;
  /** Ближайшая предыдущая тренировка на ту же группу. */
  previousTrainingId: number;
  muscleGroupId: number;
  /** Полных часов между тренировками (округление вниз, как в heatmap). */
  hoursBetween: number;
  windowHours: number;
};

/**
 * Ключ `${trainingId}:${muscleGroupId}` — для быстрой проверки «был ли конфликт»
 * в агрегациях по неделям и группам.
 */
export function recoveryConflictKey(
  trainingId: number,
  muscleGroupId: number,
): string {
  return `${trainingId}:${muscleGroupId}`;
}

export function recoveryConflictKeys(
  conflicts: RecoveryConflict[],
): Set<string> {
  return new Set(
    conflicts.map((conflict) =>
      recoveryConflictKey(conflict.trainingId, conflict.muscleGroupId),
    ),
  );
}

/**
 * Находит пары «предыдущая → текущая тренировка» по каждой группе мышц, где
 * текущая нагрузила группу раньше, чем через `windowHours` часов.
 *
 * Часы считаются через `moment.diff(..., "hours")`, то есть округляются вниз:
 * ровно 72 часа конфликтом не считаются, 71 час 59 минут — считаются.
 * Берётся ближайшая предыдущая тренировка на группу, а не самая первая.
 */
export function findRecoveryConflicts(
  trainings: RecoveryTraining[],
  loads: RecoveryLoad[],
  options: RecoveryConflictOptions = {},
): RecoveryConflict[] {
  const windowHours =
    options.windowHours ?? DEFAULT_RECOVERY_WINDOW_HOURS;

  if (trainings.length < 2 || loads.length === 0) return [];

  // группы, которые реально нагружала каждая тренировка
  const groupsByTraining = new Map<number, Set<number>>();
  for (const load of loads) {
    const groups = groupsByTraining.get(load.trainingId);
    if (groups) groups.add(load.muscleGroupId);
    else groupsByTraining.set(load.trainingId, new Set([load.muscleGroupId]));
  }

  const relevant = trainings
    .filter((training) => groupsByTraining.has(training.id))
    .sort(
      (a, b) =>
        new Date(a.plannedTo).getTime() - new Date(b.plannedTo).getTime(),
    );

  const trainingsByGroup = new Map<number, RecoveryTraining[]>();
  for (const training of relevant) {
    for (const muscleGroupId of groupsByTraining.get(training.id)!) {
      const list = trainingsByGroup.get(muscleGroupId);
      if (list) list.push(training);
      else trainingsByGroup.set(muscleGroupId, [training]);
    }
  }

  const order = new Map<number, number>(
    relevant.map((training, index) => [training.id, index]),
  );

  const conflicts: RecoveryConflict[] = [];
  for (const [muscleGroupId, groupTrainings] of trainingsByGroup) {
    for (let i = 1; i < groupTrainings.length; i++) {
      const previous = groupTrainings[i - 1];
      const current = groupTrainings[i];
      const hoursBetween = moment(current.plannedTo).diff(
        moment(previous.plannedTo),
        "hours",
      );
      if (hoursBetween < windowHours) {
        conflicts.push({
          trainingId: current.id,
          previousTrainingId: previous.id,
          muscleGroupId,
          hoursBetween,
          windowHours,
        });
      }
    }
  }

  return conflicts.sort(
    (a, b) =>
      (order.get(a.trainingId) ?? 0) - (order.get(b.trainingId) ?? 0) ||
      a.muscleGroupId - b.muscleGroupId,
  );
}
