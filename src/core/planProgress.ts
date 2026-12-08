const WEEK_MS = 7 * 86_400_000;

export type PlanTargetShape = {
  kind:
    | "EXERCISE_RESULT"
    | "EXERCISE_SCORE"
    | "BODY_WEIGHT"
    | "ADHERENCE"
    | "MUSCLE_LOAD"
    | "RECORD"
    | "TRAINING_COUNT";
  baselineValue: number;
  targetValue: number;
  direction: "UP" | "DOWN";
};

export type TargetProgress = {
  /** Фактическое значение; null — данных нет. */
  fact: number | null;
  /** Ожидание на текущую неделю: линейная интерполяция от baseline к target. */
  expected: number;
  /** Доля пути от baseline к target; null — если baseline равен target или нет факта. */
  progress: number | null;
  weekIndex: number;
  status: "achieved" | "on_track" | "ahead" | "behind" | "no_data";
};

export function weekIndexAt(
  startDate: Date,
  now: Date,
  durationWeeks: number,
): number {
  const elapsed = Math.floor((now.getTime() - startDate.getTime()) / WEEK_MS) + 1;
  return Math.min(Math.max(elapsed, 1), durationWeeks);
}

export function expectedAtWeek(
  target: PlanTargetShape,
  weekIndex: number,
  durationWeeks: number,
): number {
  if (durationWeeks <= 0) return target.targetValue;
  const clamped = Math.min(Math.max(weekIndex, 0), durationWeeks);
  const ratio = clamped / durationWeeks;
  return (
    target.baselineValue +
    (target.targetValue - target.baselineValue) * ratio
  );
}

function isReached(target: PlanTargetShape, fact: number): boolean {
  return target.direction === "DOWN"
    ? fact <= target.targetValue
    : fact >= target.targetValue;
}

/**
 * Статус таргета: факт против линейного ожидания на текущую неделю. Отклонение
 * в пределах 5% пути считается «по графику», чтобы шум измерений не давал ложных сигналов.
 */
export function evaluateTarget(
  target: PlanTargetShape,
  input: {
    startDate: Date;
    durationWeeks: number;
    now: Date;
    fact: number | null;
  },
): TargetProgress {
  const weekIndex = weekIndexAt(
    input.startDate,
    input.now,
    input.durationWeeks,
  );
  const expected = expectedAtWeek(target, weekIndex, input.durationWeeks);
  const span = Math.abs(target.targetValue - target.baselineValue);

  if (input.fact === null) {
    return { fact: null, expected, progress: null, weekIndex, status: "no_data" };
  }

  const fact = input.fact;
  const progress =
    span === 0
      ? null
      : (fact - target.baselineValue) /
        (target.targetValue - target.baselineValue);

  if (isReached(target, fact)) {
    return { fact, expected, progress, weekIndex, status: "achieved" };
  }
  if (span === 0) {
    return { fact, expected, progress, weekIndex, status: "on_track" };
  }

  const tolerance = span * 0.05;
  const gap =
    target.direction === "DOWN" ? expected - fact : fact - expected;

  if (gap > tolerance) {
    return { fact, expected, progress, weekIndex, status: "ahead" };
  }
  if (gap < -tolerance) {
    return { fact, expected, progress, weekIndex, status: "behind" };
  }
  return { fact, expected, progress, weekIndex, status: "on_track" };
}
