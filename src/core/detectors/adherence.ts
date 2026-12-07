import type { Training } from "@prisma/client";
import {
  resolveTrainingStatus,
  type TrainingStatus,
} from "@/core/trainingSummary";

/**
 * Приверженность плану: сколько тренировок выполнено, сколько пропущено,
 * сколько ещё только предстоит. Статус берётся из `resolveTrainingStatus`,
 * формула не дублируется.
 */

export type AdherenceTraining = Pick<
  Training,
  "id" | "plannedTo" | "startedAt" | "completedAt"
>;

export type AdherenceCounts = Record<TrainingStatus, number>;

export type AdherenceReport = {
  total: number;
  counts: AdherenceCounts;
  planned: number;
  active: number;
  done: number;
  missed: number;
  /** done + missed: тренировки, исход которых уже известен. */
  decided: number;
  /** Доля выполненных среди решённых, 0..1; `null`, если решённых нет. */
  adherenceRate: number | null;
  /** То же в процентах. */
  adherencePercent: number | null;
  /** Пропущенные тренировки — чтобы агент мог показать их пользователю. */
  missedTrainings: { id: number; plannedTo: Date }[];
};

export function computeAdherence(
  trainings: AdherenceTraining[],
  now: Date = new Date(),
): AdherenceReport {
  const counts: AdherenceCounts = {
    planned: 0,
    active: 0,
    done: 0,
    missed: 0,
  };
  const missedTrainings: { id: number; plannedTo: Date }[] = [];

  for (const training of trainings) {
    const status = resolveTrainingStatus(training, now);
    counts[status]++;
    if (status === "missed") {
      missedTrainings.push({ id: training.id, plannedTo: training.plannedTo });
    }
  }

  const decided = counts.done + counts.missed;
  const adherenceRate = decided > 0 ? counts.done / decided : null;

  return {
    total: trainings.length,
    counts,
    planned: counts.planned,
    active: counts.active,
    done: counts.done,
    missed: counts.missed,
    decided,
    adherenceRate,
    adherencePercent: adherenceRate === null ? null : adherenceRate * 100,
    missedTrainings,
  };
}
