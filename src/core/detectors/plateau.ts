import type { TrainingExerciseScore } from "@prisma/client";
import {
  computeLikeForLikeComparisons,
  type LikeForLikeComparison,
  type TrainingWithDynamics,
} from "@/core/dynamicsPage";

/**
 * Детектор плато и регресса.
 *
 * Работает на уже сохранённых полях: `TrainingExerciseScore.score` (логарифмическая
 * оценка упражнения в разрезе цели) и like-for-like `delta` из
 * `computeLikeForLikeComparisons` (процент изменения выполненной сложности между
 * тренировками с одинаковой `muscleSignature`).
 *
 * Обе функции чистые: БД не трогают, сортировка входного массива — часть алгоритма,
 * поэтому запрос должен отдавать точки в любом порядке.
 */

/** Сколько последних переходов «точка → точка» без роста считать плато. */
export const DEFAULT_PLATEAU_POINTS = 3;

/** Минимальный относительный прирост в процентах, который считается ростом. */
export const DEFAULT_PLATEAU_DELTA_THRESHOLD = 1;

export type PlateauVerdict =
  | "growth"
  | "plateau"
  | "regression"
  | "insufficient_data";

export type PlateauOptions = {
  /** Сколько последних переходов без роста считать плато (по умолчанию 3). */
  plateauPoints?: number;
  /** Порог дельты в процентах: прирост меньше порога ростом не считается (по умолчанию 1). */
  deltaThreshold?: number;
};

/** Точка истории упражнения: минимум полей, которые нужны детектору. */
export type PlateauScorePoint = Pick<
  TrainingExerciseScore,
  "id" | "createdAt" | "score"
>;

export type PlateauAnalysis = {
  verdict: PlateauVerdict;
  /** Пояснение вердикта по-русски — чтобы агент не пересказывал числа вслух. */
  reason: string;
  /** Сколько точек рассмотрено. */
  points: number;
  /** С каким порогом считалось (эхо параметров). */
  plateauPoints: number;
  deltaThreshold: number;
  /** Сколько последних переходов подряд не дали роста. */
  flatTransitions: number;
  /** Сколько последних переходов подряд дали снижение. */
  declineTransitions: number;
  /** Относительные изменения между соседними точками, от старой к новой, в процентах. */
  deltas: (number | null)[];
  lastValue: number | null;
  bestValue: number | null;
  /** На сколько процентов последнее значение ниже лучшего. */
  changeFromBestPercent: number | null;
};

export type LikeForLikePlateau = {
  muscleSignature: string;
  comparisons: number;
  lastDelta: number | null;
  analysis: PlateauAnalysis;
};

/**
 * Относительное изменение в процентах. `null`, если предыдущее значение равно нулю
 * или одно из значений не число: тогда переход считается отсутствием роста.
 */
export function relativeDeltaPercent(
  prev: number,
  cur: number,
): number | null {
  if (!Number.isFinite(prev) || !Number.isFinite(cur)) return null;
  if (prev === 0) return null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}

function resolveOptions(options: PlateauOptions) {
  const plateauPoints = Math.max(
    1,
    Math.floor(options.plateauPoints ?? DEFAULT_PLATEAU_POINTS),
  );
  const deltaThreshold = Math.max(
    0,
    options.deltaThreshold ?? DEFAULT_PLATEAU_DELTA_THRESHOLD,
  );
  return { plateauPoints, deltaThreshold };
}

type TransitionVerdict = Pick<
  PlateauAnalysis,
  | "verdict"
  | "reason"
  | "flatTransitions"
  | "declineTransitions"
  | "plateauPoints"
  | "deltaThreshold"
>;

/**
 * Ядро детектора: ряд относительных дельт (от старой точки к новой) → вердикт.
 * Переход с `null`-дельтой считается отсутствием роста, но не считается снижением.
 */
export function analyzePlateauTransitions(
  deltas: (number | null)[],
  options: PlateauOptions = {},
): TransitionVerdict {
  const { plateauPoints, deltaThreshold } = resolveOptions(options);

  let flatTransitions = 0;
  let declineTransitions = 0;
  let declineBroken = false;

  for (let i = deltas.length - 1; i >= 0; i--) {
    const delta = deltas[i];
    if (delta !== null && delta >= deltaThreshold) break;

    flatTransitions++;
    if (!declineBroken && delta !== null && delta <= -deltaThreshold) {
      declineTransitions++;
    } else {
      declineBroken = true;
    }
  }

  if (deltas.length === 0) {
    return {
      verdict: "insufficient_data",
      reason: "Недостаточно точек: для оценки тренда нужно минимум две.",
      flatTransitions: 0,
      declineTransitions: 0,
      plateauPoints,
      deltaThreshold,
    };
  }

  if (declineTransitions >= plateauPoints) {
    return {
      verdict: "regression",
      reason: `Последние ${declineTransitions} переходов подряд снижаются сильнее порога ${deltaThreshold}% — регресс.`,
      flatTransitions,
      declineTransitions,
      plateauPoints,
      deltaThreshold,
    };
  }

  if (flatTransitions >= plateauPoints) {
    return {
      verdict: "plateau",
      reason: `Последние ${flatTransitions} переходов подряд не дали роста выше порога ${deltaThreshold}% — плато.`,
      flatTransitions,
      declineTransitions,
      plateauPoints,
      deltaThreshold,
    };
  }

  return {
    verdict: "growth",
    reason: `Рост есть: серия без роста (${flatTransitions}) короче порога плато (${plateauPoints}).`,
    flatTransitions,
    declineTransitions,
    plateauPoints,
    deltaThreshold,
  };
}

function summarizeValues(values: number[]) {
  if (!values.length) {
    return { lastValue: null, bestValue: null, changeFromBestPercent: null };
  }
  const lastValue = values[values.length - 1];
  const bestValue = values.reduce((best, v) => (v > best ? v : best), values[0]);
  const changeFromBestPercent =
    bestValue === 0 ? null : ((lastValue - bestValue) / Math.abs(bestValue)) * 100;
  return { lastValue, bestValue, changeFromBestPercent };
}

/**
 * Плато и регресс по истории `TrainingExerciseScore` одного упражнения и цели.
 * Пустая история и одна точка дают `insufficient_data`, а не «плато».
 */
export function detectScorePlateau(
  points: PlateauScorePoint[],
  options: PlateauOptions = {},
): PlateauAnalysis {
  const { plateauPoints, deltaThreshold } = resolveOptions(options);

  const sorted = [...points].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const values = sorted.map((point) => point.score);

  const deltas: (number | null)[] = [];
  for (let i = 1; i < values.length; i++) {
    deltas.push(relativeDeltaPercent(values[i - 1], values[i]));
  }

  return {
    ...analyzePlateauTransitions(deltas, { plateauPoints, deltaThreshold }),
    points: sorted.length,
    deltas,
    ...summarizeValues(values),
  };
}

/**
 * Плато и регресс по like-for-like дельте: сравнения уже сгруппированы по
 * `muscleSignature`, поэтому вердикт считается отдельно на каждую подпись.
 */
export function detectLikeForLikePlateau(
  comparisons: LikeForLikeComparison[],
  options: PlateauOptions = {},
): LikeForLikePlateau[] {
  const { plateauPoints, deltaThreshold } = resolveOptions(options);

  const bySignature = new Map<string, LikeForLikeComparison[]>();
  for (const comparison of comparisons) {
    if (!comparison.muscleSignature) continue;
    const list = bySignature.get(comparison.muscleSignature);
    if (list) list.push(comparison);
    else bySignature.set(comparison.muscleSignature, [comparison]);
  }

  const result: LikeForLikePlateau[] = [];
  for (const [muscleSignature, group] of bySignature) {
    const deltas = group.map((comparison) => comparison.delta);
    const values = group
      .map((comparison) => comparison.currentDifficulty)
      .filter((value) => Number.isFinite(value));

    result.push({
      muscleSignature,
      comparisons: group.length,
      lastDelta: deltas.length ? deltas[deltas.length - 1] : null,
      analysis: {
        ...analyzePlateauTransitions(deltas, { plateauPoints, deltaThreshold }),
        // точек на одну больше, чем переходов: последняя тренировка тоже участвует
        points: group.length + 1,
        deltas,
        ...summarizeValues(values),
      },
    });
  }

  return result.sort((a, b) =>
    a.muscleSignature.localeCompare(b.muscleSignature, "ru"),
  );
}

/**
 * Удобная обёртка: тренировки → like-for-like сравнения → вердикты по подписям.
 * Использует существующий `computeLikeForLikeComparisons`, формулу дельты не дублирует.
 */
export function detectTrainingPlateau(
  trainings: TrainingWithDynamics[],
  options: PlateauOptions = {},
): LikeForLikePlateau[] {
  return detectLikeForLikePlateau(
    computeLikeForLikeComparisons(trainings),
    options,
  );
}
