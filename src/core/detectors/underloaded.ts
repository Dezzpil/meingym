import { SorenessIntensity } from "@prisma/client";
import type { MuscleSorenessEntry, TrainingMuscleStat } from "@prisma/client";

/**
 * Недогруженные мышцы: тренировались, но почти не отзывались болезненностью.
 *
 * Правило: мышца тренировалась минимум в 2 тренировках и более чем в половине
 * случаев болезненность была `NONE` или `LIGHT`.
 *
 * Это чистая часть `findUnderLoadedMuscles` (`src/core/soreness.ts`): запрос в БД
 * остаётся там, здесь только правило и параметр окна.
 */

/** Сколько последних тренировок с болезненностью рассматривать. */
export const DEFAULT_UNDERLOADED_WINDOW = 5;
/** Минимум тренировок, чтобы вообще судить о мышце. */
export const UNDERLOADED_MIN_TRAININGS = 2;
/** Доля случаев с низкой болезненностью: строго больше этого значения. */
export const UNDERLOADED_LOW_SHARE = 0.5;

export type UnderLoadedStat = Pick<
  TrainingMuscleStat,
  "muscleId" | "asAgonyCnt" | "asSynerCnt"
> & {
  muscleTitle: string;
  groupTitle: string;
};

export type UnderLoadedTraining = {
  trainingId: number;
  completedAt: Date | null;
  stats: UnderLoadedStat[];
  soreness: Pick<MuscleSorenessEntry, "muscleId" | "intensity">[];
};

export type UnderLoadedOptions = {
  /** Сколько последних тренировок с болезненностью рассматривать (по умолчанию 5). */
  window?: number;
  /** Минимум тренировок на мышцу (по умолчанию 2). */
  minTrainings?: number;
  /** Порог доли низкой болезненности, строго больше (по умолчанию 0.5). */
  lowShareThreshold?: number;
  /** Сколько мышц вернуть (по умолчанию 5). */
  limit?: number;
};

export type UnderLoadedMuscleResult = {
  muscleId: number;
  muscleTitle: string;
  groupTitle: string;
  trainedCount: number;
  lowSorenessCount: number;
  /** Доля случаев с `NONE`/`LIGHT`, 0..1. */
  lowSorenessShare: number;
};

function isLowSoreness(intensity: SorenessIntensity): boolean {
  return (
    intensity === SorenessIntensity.NONE || intensity === SorenessIntensity.LIGHT
  );
}

/**
 * Отбирает недогруженные мышцы по уже загруженным тренировкам.
 *
 * Окно применяется к самым свежим тренировкам: вход сортируется по `completedAt`
 * по убыванию, берутся первые `window` штук. Тренировки без `completedAt`
 * игнорируются. Учитываются только мышцы, которые реально работали
 * (`asAgonyCnt > 0` или `asSynerCnt > 0`). Отсутствующая запись болезненности
 * считается `NONE`.
 */
export function detectUnderLoadedMuscles(
  trainings: UnderLoadedTraining[],
  options: UnderLoadedOptions = {},
): UnderLoadedMuscleResult[] {
  const window = Math.max(
    1,
    Math.floor(options.window ?? DEFAULT_UNDERLOADED_WINDOW),
  );
  const minTrainings = Math.max(
    1,
    Math.floor(options.minTrainings ?? UNDERLOADED_MIN_TRAININGS),
  );
  const lowShareThreshold =
    options.lowShareThreshold ?? UNDERLOADED_LOW_SHARE;
  const limit = Math.max(0, Math.floor(options.limit ?? 5));

  const recent = trainings
    .filter((training) => training.completedAt !== null)
    .sort(
      (a, b) =>
        new Date(b.completedAt!).getTime() - new Date(a.completedAt!).getTime(),
    )
    .slice(0, window);

  const stats = new Map<number, UnderLoadedMuscleResult>();

  for (const training of recent) {
    const soreness = new Map(
      training.soreness.map((entry) => [entry.muscleId, entry.intensity]),
    );

    for (const stat of training.stats) {
      if (stat.asAgonyCnt <= 0 && stat.asSynerCnt <= 0) continue;

      const intensity = soreness.get(stat.muscleId) ?? SorenessIntensity.NONE;
      const low = isLowSoreness(intensity);
      const existing = stats.get(stat.muscleId);

      if (existing) {
        existing.trainedCount++;
        if (low) existing.lowSorenessCount++;
        existing.lowSorenessShare = existing.lowSorenessCount / existing.trainedCount;
      } else {
        stats.set(stat.muscleId, {
          muscleId: stat.muscleId,
          muscleTitle: stat.muscleTitle,
          groupTitle: stat.groupTitle,
          trainedCount: 1,
          lowSorenessCount: low ? 1 : 0,
          lowSorenessShare: low ? 1 : 0,
        });
      }
    }
  }

  return Array.from(stats.values())
    .filter(
      (muscle) =>
        muscle.trainedCount >= minTrainings &&
        muscle.lowSorenessCount / muscle.trainedCount > lowShareThreshold,
    )
    .sort((a, b) => b.lowSorenessShare - a.lowSorenessShare)
    .slice(0, limit);
}
