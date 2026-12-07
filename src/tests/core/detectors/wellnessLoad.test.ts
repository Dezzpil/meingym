import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CORRELATION_CAVEAT,
  DEFAULT_MIN_CORRELATION_POINTS,
  correlateWellnessLoad,
  correlationStrength,
  pearsonCorrelation,
} from "@/core/detectors/wellnessLoad";
import type { Checkup, Training } from "@prisma/client";

type TrainingLite = Pick<Training, "id" | "executedDifficultyScore">;
type CheckupLite = Pick<
  Checkup,
  "trainingId" | "sleep" | "stressPresent" | "burnoutScore"
>;

function sample(
  id: number,
  load: number,
  sleep: number,
  stressPresent: boolean | null,
  burnoutScore: number | null,
): { training: TrainingLite; checkup: CheckupLite } {
  return {
    training: { id, executedDifficultyScore: load },
    checkup: { trainingId: id, sleep, stressPresent, burnoutScore },
  };
}

/** n точек с линейной связью: sleep растёт вместе с нагрузкой. */
function positiveSamples(n: number) {
  return Array.from({ length: n }, (_, i) =>
    sample(i + 1, 10 + i * 2, 1 + (i % 5), i % 3 === 0, 1 + i * 0.25),
  );
}

describe("pearsonCorrelation", () => {
  it("идеальная положительная связь — 1", () => {
    const r = pearsonCorrelation([1, 2, 3, 4], [2, 4, 6, 8]);
    assert.ok(r !== null);
    assert.ok(Math.abs(r - 1) < 1e-9);
  });

  it("идеальная отрицательная связь — -1", () => {
    const r = pearsonCorrelation([1, 2, 3, 4], [8, 6, 4, 2]);
    assert.ok(r !== null);
    assert.ok(Math.abs(r + 1) < 1e-9);
  });

  it("нулевая дисперсия — null", () => {
    assert.equal(pearsonCorrelation([3, 3, 3], [1, 2, 3]), null);
    assert.equal(pearsonCorrelation([1, 2, 3], [3, 3, 3]), null);
  });

  it("меньше двух точек и разные длины — null", () => {
    assert.equal(pearsonCorrelation([1], [1]), null);
    assert.equal(pearsonCorrelation([1, 2], [1]), null);
  });
});

describe("correlationStrength", () => {
  it("классифицирует силу связи по модулю", () => {
    assert.equal(correlationStrength(0.9), "strong");
    assert.equal(correlationStrength(-0.9), "strong");
    assert.equal(correlationStrength(0.5), "moderate");
    assert.equal(correlationStrength(0.25), "weak");
    assert.equal(correlationStrength(0.05), "none");
  });
});

describe("correlateWellnessLoad", () => {
  it("пустой вход — отказ по всем факторам", () => {
    const result = correlateWellnessLoad([]);
    assert.equal(result.method, "pearson");
    assert.equal(result.minPoints, DEFAULT_MIN_CORRELATION_POINTS);
    assert.equal(result.samples, 0);
    assert.equal(result.load, null);
    assert.equal(result.factors.length, 3);
    for (const factor of result.factors) {
      assert.equal(factor.status, "insufficient_data");
      assert.equal(factor.r, null);
      assert.equal(factor.missing, DEFAULT_MIN_CORRELATION_POINTS);
    }
  });

  it("мало точек — явный отказ с числом недостающих", () => {
    const result = correlateWellnessLoad(positiveSamples(4));
    const sleep = result.factors.find((f) => f.factor === "sleep")!;
    assert.equal(sleep.status, "insufficient_data");
    assert.equal(sleep.n, 4);
    assert.equal(sleep.required, DEFAULT_MIN_CORRELATION_POINTS);
    assert.equal(sleep.missing, DEFAULT_MIN_CORRELATION_POINTS - 4);
    assert.equal(sleep.r, null);
    assert.equal(sleep.strength, null);
    assert.ok(sleep.reason && sleep.reason.includes("не хватает"));
  });

  it("минимум точек задаётся аргументом", () => {
    const result = correlateWellnessLoad(positiveSamples(4), { minPoints: 4 });
    const sleep = result.factors.find((f) => f.factor === "sleep")!;
    assert.equal(sleep.status, "ok");
    assert.equal(sleep.missing, 0);
    assert.ok(sleep.r !== null);
  });

  it("идеальная положительная связь сна и нагрузки", () => {
    const samples = Array.from({ length: 12 }, (_, i) =>
      sample(i + 1, 10 + i, 1 + i, true, null),
    );
    const result = correlateWellnessLoad(samples);
    const sleep = result.factors.find((f) => f.factor === "sleep")!;
    assert.equal(sleep.status, "ok");
    assert.ok(sleep.r !== null);
    assert.ok(Math.abs(sleep.r - 1) < 1e-9);
    assert.equal(sleep.strength, "strong");
    assert.equal(sleep.direction, "positive");
  });

  it("переключатель считается как 0/1: стресс на лёгких тренировках — отрицательная связь", () => {
    const samples = Array.from({ length: 12 }, (_, i) =>
      sample(i + 1, 10 + i, 3, i < 6, null),
    );
    const result = correlateWellnessLoad(samples);
    const stress = result.factors.find((f) => f.factor === "stressPresent")!;
    assert.equal(stress.status, "ok");
    assert.equal(stress.n, 12);
    assert.ok(stress.r !== null);
    assert.ok(stress.r < -0.8);
    assert.equal(stress.strength, "strong");
    assert.equal(stress.direction, "negative");
  });

  it("пропущенный ответ по переключателю снимает точку, а не превращает её в «нет»", () => {
    const samples = Array.from({ length: 12 }, (_, i) =>
      sample(i + 1, 10 + i, 1 + (i % 5), i < 8 ? i % 2 === 0 : null, null),
    );
    const result = correlateWellnessLoad(samples);
    const stress = result.factors.find((f) => f.factor === "stressPresent")!;
    assert.equal(stress.n, 8);
    assert.equal(stress.missing, DEFAULT_MIN_CORRELATION_POINTS - 8);
    assert.equal(stress.status, "insufficient_data");
  });

  it("нулевая дисперсия фактора — коэффициент не определён", () => {
    const samples = Array.from({ length: 12 }, (_, i) =>
      sample(i + 1, 10 + i, 3, i % 2 === 0, null),
    );
    const result = correlateWellnessLoad(samples);
    const sleep = result.factors.find((f) => f.factor === "sleep")!;
    assert.equal(sleep.status, "zero_variance");
    assert.equal(sleep.r, null);
    assert.ok(sleep.reason && sleep.reason.includes("дисперсия"));
  });

  it("фактор без значений не считается отказом по дисперсии", () => {
    const samples = Array.from({ length: 12 }, (_, i) =>
      sample(i + 1, 10 + i, 1 + i, i % 2 === 1, null),
    );
    const result = correlateWellnessLoad(samples);
    const burnout = result.factors.find((f) => f.factor === "burnoutScore")!;
    assert.equal(burnout.status, "insufficient_data");
    assert.equal(burnout.n, 0);
  });

  it("тренировки без фактической нагрузки не участвуют", () => {
    const samples = [
      ...Array.from({ length: 10 }, (_, i) =>
        sample(i + 1, 10 + i, 1 + i, i % 2 === 0, null),
      ),
      sample(100, 0, 5, true, null),
      sample(101, 0, 5, true, null),
    ];
    const result = correlateWellnessLoad(samples);
    assert.equal(result.samples, 10);
    const sleep = result.factors.find((f) => f.factor === "sleep")!;
    assert.equal(sleep.status, "ok");
    assert.equal(sleep.n, 10);
  });

  it("всегда возвращает оговорку про причинность", () => {
    const result = correlateWellnessLoad(positiveSamples(12));
    assert.equal(result.caveat, CORRELATION_CAVEAT);
    assert.ok(result.caveat.includes("не означает причинность"));
  });

  it("считает сводку по нагрузке", () => {
    const result = correlateWellnessLoad(positiveSamples(12));
    assert.ok(result.load !== null);
    assert.equal(result.load!.n, 12);
    assert.ok(Math.abs(result.load!.min - 10) < 1e-9);
    assert.ok(Math.abs(result.load!.max - 32) < 1e-9);
    assert.ok(Math.abs(result.load!.mean - 21) < 1e-9);
  });
});
