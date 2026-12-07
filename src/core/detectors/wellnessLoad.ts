import type { Checkup, Training } from "@prisma/client";

/**
 * Связь самочувствия (`Checkup`: выгорание, сон, наличие стресса) с фактической
 * нагрузкой тренировки (`Training.executedDifficultyScore`).
 *
 * Метод — Пирсон. Спирмен сознательно не считается: для агента важна линейная
 * связь в тех же единицах, а ранги скрывают её силу. Для бинарного фактора
 * (стресс «есть/нету») коэффициент Пирсона совпадает с точечно-бисериальным.
 */

/** Минимум пар для расчёта корреляции. */
export const DEFAULT_MIN_CORRELATION_POINTS = 10;

export const WELLNESS_FACTORS = [
  "burnoutScore",
  "sleep",
  "stressPresent",
] as const;
export type WellnessFactor = (typeof WELLNESS_FACTORS)[number];

export type WellnessTraining = Pick<Training, "id" | "executedDifficultyScore">;
export type WellnessCheckup = Pick<
  Checkup,
  "trainingId" | "sleep" | "stressPresent" | "burnoutScore"
>;

export type WellnessLoadSample = {
  training: WellnessTraining;
  checkup: WellnessCheckup;
};

export type CorrelationStatus = "ok" | "insufficient_data" | "zero_variance";
export type CorrelationStrength = "strong" | "moderate" | "weak" | "none";

export type CorrelationOutcome = {
  factor: WellnessFactor;
  status: CorrelationStatus;
  /** Сколько пар реально участвовало. */
  n: number;
  /** Сколько пар требовалось. */
  required: number;
  /** Сколько пар не хватает (0, если достаточно). */
  missing: number;
  /** Коэффициент Пирсона, -1..1; `null`, если не определён. */
  r: number | null;
  strength: CorrelationStrength | null;
  direction: "positive" | "negative" | null;
  reason: string | null;
};

export type WellnessLoadCorrelation = {
  method: "pearson";
  minPoints: number;
  /** Сколько тренировок с заполненным самочувствием и фактической нагрузкой. */
  samples: number;
  load: { n: number; mean: number; min: number; max: number } | null;
  factors: CorrelationOutcome[];
  caveat: string;
};

/**
 * Оговорка, которая всегда возвращается вместе с коэффициентами:
 * корреляция не означает причинность.
 */
export const CORRELATION_CAVEAT =
  "Корреляция показывает только совместное изменение величин и не означает причинность: " +
  "связь может объясняться третьим фактором (объём тренировок, режим сна, бытовые нагрузки) " +
  "или обратной причинностью — высокая нагрузка может быть следствием хорошего самочувствия, " +
  "а не его причиной. Используй результат как гипотезу, а не как вывод.";

/**
 * Коэффициент корреляции Пирсона. `null`, если точек меньше двух, длины не совпадают
 * или у одной из величин нулевая дисперсия.
 */
export function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 2) return null;

  const n = xs.length;
  const meanX = xs.reduce((sum, value) => sum + value, 0) / n;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / n;

  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }

  if (varianceX === 0 || varianceY === 0) return null;

  const r = covariance / Math.sqrt(varianceX * varianceY);
  if (!Number.isFinite(r)) return null;
  return Math.max(-1, Math.min(1, r));
}

export function correlationStrength(r: number): CorrelationStrength {
  const abs = Math.abs(r);
  if (abs >= 0.7) return "strong";
  if (abs >= 0.4) return "moderate";
  if (abs >= 0.2) return "weak";
  return "none";
}

function factorValue(checkup: WellnessCheckup, factor: WellnessFactor) {
  const value = checkup[factor];
  // Переключатель отвечает «да/нет» — на оси корреляции это 1/0, отсутствие
  // ответа (null) точку убирает, а не превращает в «нет».
  if (typeof value === "boolean") return value ? 1 : 0;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Корреляция каждого фактора самочувствия с фактической сложностью тренировки.
 *
 * Точки без фактической нагрузки (`executedDifficultyScore <= 0`) и без значения
 * фактора не участвуют. Если пар меньше `minPoints`, возвращается явный отказ
 * `insufficient_data` с числом недостающих точек, а не «слабая связь».
 */
export function correlateWellnessLoad(
  samples: WellnessLoadSample[],
  options: { minPoints?: number } = {},
): WellnessLoadCorrelation {
  const minPoints = Math.max(
    2,
    Math.floor(options.minPoints ?? DEFAULT_MIN_CORRELATION_POINTS),
  );

  // 0 в executedDifficultyScore означает «данных о выполнении нет», а не лёгкую тренировку
  const usable = samples.filter(
    (sample) =>
      Number.isFinite(sample.training.executedDifficultyScore) &&
      sample.training.executedDifficultyScore > 0,
  );

  const loads = usable.map((sample) => sample.training.executedDifficultyScore);
  const load = loads.length
    ? {
        n: loads.length,
        mean: loads.reduce((sum, value) => sum + value, 0) / loads.length,
        min: loads.reduce(
          (min, value) => (value < min ? value : min),
          loads[0],
        ),
        max: loads.reduce(
          (max, value) => (value > max ? value : max),
          loads[0],
        ),
      }
    : null;

  const factors: CorrelationOutcome[] = WELLNESS_FACTORS.map((factor) => {
    const pairs = usable
      .map((sample) => ({
        x: factorValue(sample.checkup, factor),
        y: sample.training.executedDifficultyScore,
      }))
      .filter((pair): pair is { x: number; y: number } => pair.x !== null);

    const n = pairs.length;
    const missing = Math.max(0, minPoints - n);

    if (missing > 0) {
      return {
        factor,
        status: "insufficient_data",
        n,
        required: minPoints,
        missing,
        r: null,
        strength: null,
        direction: null,
        reason: `Недостаточно точек для корреляции: есть ${n}, нужно ${minPoints} — не хватает ${missing}.`,
      };
    }

    const r = pearsonCorrelation(
      pairs.map((pair) => pair.x),
      pairs.map((pair) => pair.y),
    );

    if (r === null) {
      return {
        factor,
        status: "zero_variance",
        n,
        required: minPoints,
        missing: 0,
        r: null,
        strength: null,
        direction: null,
        reason:
          "У одной из величин нулевая дисперсия (значение не менялось) — коэффициент корреляции не определён.",
      };
    }

    return {
      factor,
      status: "ok",
      n,
      required: minPoints,
      missing: 0,
      r,
      strength: correlationStrength(r),
      direction: r >= 0 ? "positive" : "negative",
      reason: null,
    };
  });

  return {
    method: "pearson",
    minPoints,
    samples: usable.length,
    load,
    factors,
    caveat: CORRELATION_CAVEAT,
  };
}
