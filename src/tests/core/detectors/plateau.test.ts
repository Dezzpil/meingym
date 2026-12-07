import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PLATEAU_DELTA_THRESHOLD,
  DEFAULT_PLATEAU_POINTS,
  analyzePlateauTransitions,
  detectScorePlateau,
  detectTrainingPlateau,
  relativeDeltaPercent,
} from "@/core/detectors/plateau";
import type { TrainingExerciseScore, Training } from "@prisma/client";

type ScorePoint = Pick<TrainingExerciseScore, "id" | "createdAt" | "score">;

type TrainingLite = Pick<
  Training,
  | "id"
  | "plannedTo"
  | "completedAt"
  | "difficultyScore"
  | "executedDifficultyScore"
  | "muscleSignature"
>;

function closeTo(actual: number | null, expected: number) {
  assert.ok(actual !== null, `ожидалось число, получено ${actual}`);
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `ожидалось ${expected}, получено ${actual}`,
  );
}

function point(id: number, day: number, score: number): ScorePoint {
  return { id, createdAt: new Date(Date.UTC(2026, 0, day)), score };
}

function training(
  id: number,
  day: number,
  executedDifficultyScore: number,
  muscleSignature: string | null,
): TrainingLite {
  return {
    id,
    plannedTo: new Date(Date.UTC(2026, 0, day)),
    completedAt: new Date(Date.UTC(2026, 0, day)),
    difficultyScore: executedDifficultyScore,
    executedDifficultyScore,
    muscleSignature,
  };
}

describe("relativeDeltaPercent", () => {
  it("считает относительное изменение в процентах", () => {
    closeTo(relativeDeltaPercent(10, 12), 20);
    closeTo(relativeDeltaPercent(10, 8), -20);
  });

  it("возвращает null при нулевом предыдущем значении", () => {
    assert.equal(relativeDeltaPercent(0, 5), null);
  });
});

describe("analyzePlateauTransitions", () => {
  it("пустой ряд — недостаточно данных", () => {
    const result = analyzePlateauTransitions([]);
    assert.equal(result.verdict, "insufficient_data");
  });

  it("серия без роста длиной с порог — плато", () => {
    const result = analyzePlateauTransitions([0, 0, 0]);
    assert.equal(result.verdict, "plateau");
    assert.equal(result.flatTransitions, 3);
  });

  it("серия снижений длиной с порог — регресс", () => {
    const result = analyzePlateauTransitions([-5, -5, -5]);
    assert.equal(result.verdict, "regression");
    assert.equal(result.declineTransitions, 3);
  });

  it("рост в последнем переходе обрывает серию", () => {
    const result = analyzePlateauTransitions([0, 0, 0, 10]);
    assert.equal(result.verdict, "growth");
    assert.equal(result.flatTransitions, 0);
  });

  it("null-дельта считается отсутствием роста, но не снижением", () => {
    const result = analyzePlateauTransitions([null, null, null]);
    assert.equal(result.verdict, "plateau");
    assert.equal(result.declineTransitions, 0);
  });

  it("принимает пороги аргументами", () => {
    // при plateauPoints = 2 двух переходов без роста уже хватает
    const result = analyzePlateauTransitions([0, 0], { plateauPoints: 2 });
    assert.equal(result.verdict, "plateau");
    assert.equal(result.plateauPoints, 2);
  });
});

describe("detectScorePlateau", () => {
  it("пустая история — insufficient_data", () => {
    const result = detectScorePlateau([]);
    assert.equal(result.verdict, "insufficient_data");
    assert.equal(result.points, 0);
    assert.equal(result.lastValue, null);
    assert.equal(result.bestValue, null);
    assert.deepEqual(result.deltas, []);
  });

  it("одна точка — insufficient_data", () => {
    const result = detectScorePlateau([point(1, 1, 10)]);
    assert.equal(result.verdict, "insufficient_data");
    assert.equal(result.points, 1);
    assert.equal(result.lastValue, 10);
  });

  it("рост: последние переходы растут выше порога", () => {
    const result = detectScorePlateau([
      point(1, 1, 10),
      point(2, 2, 11),
      point(3, 3, 12),
      point(4, 4, 13.5),
    ]);
    assert.equal(result.verdict, "growth");
    assert.equal(result.points, 4);
    closeTo(result.lastValue!, 13.5);
    closeTo(result.bestValue!, 13.5);
    closeTo(result.changeFromBestPercent!, 0);
  });

  it("плато: три перехода подряд без роста", () => {
    const result = detectScorePlateau([
      point(1, 1, 10),
      point(2, 2, 10),
      point(3, 3, 10),
      point(4, 4, 10),
    ]);
    assert.equal(result.verdict, "plateau");
    assert.equal(result.flatTransitions, 3);
    assert.equal(result.declineTransitions, 0);
  });

  it("плато: рост меньше порога дельты не считается ростом", () => {
    // прирост 0.5% при пороге 1% — плато
    const result = detectScorePlateau([
      point(1, 1, 100),
      point(2, 2, 100.5),
      point(3, 3, 101),
      point(4, 4, 101.5),
    ]);
    assert.equal(result.verdict, "plateau");

    // тот же ряд с порогом 0.1% — рост
    const growth = detectScorePlateau(
      [point(1, 1, 100), point(2, 2, 100.5), point(3, 3, 101), point(4, 4, 101.5)],
      { deltaThreshold: 0.1 },
    );
    assert.equal(growth.verdict, "growth");
  });

  it("регресс: серия снижений", () => {
    const result = detectScorePlateau([
      point(1, 1, 20),
      point(2, 2, 18),
      point(3, 3, 16),
      point(4, 4, 14),
    ]);
    assert.equal(result.verdict, "regression");
    assert.equal(result.declineTransitions, 3);
    closeTo(result.bestValue!, 20);
    closeTo(result.lastValue!, 14);
    closeTo(result.changeFromBestPercent!, -30);
  });

  it("сортирует точки по дате, а не по порядку в массиве", () => {
    const result = detectScorePlateau([
      point(3, 3, 12),
      point(1, 1, 10),
      point(2, 2, 11),
    ]);
    assert.equal(result.verdict, "growth");
    closeTo(result.deltas[0]!, 10);
  });

  it("использует значения по умолчанию", () => {
    const result = detectScorePlateau([]);
    assert.equal(result.plateauPoints, DEFAULT_PLATEAU_POINTS);
    assert.equal(result.deltaThreshold, DEFAULT_PLATEAU_DELTA_THRESHOLD);
  });
});

describe("detectTrainingPlateau", () => {
  it("пустой список тренировок — пустой результат", () => {
    assert.deepEqual(detectTrainingPlateau([]), []);
  });

  it("тренировки без подписи не дают сравнений", () => {
    const result = detectTrainingPlateau([
      training(1, 1, 10, null),
      training(2, 8, 12, null),
    ]);
    assert.deepEqual(result, []);
  });

  it("одна тренировка с подписью не даёт сравнений", () => {
    const result = detectTrainingPlateau([training(1, 1, 10, "abc")]);
    assert.deepEqual(result, []);
  });

  it("рост like-for-like", () => {
    const result = detectTrainingPlateau([
      training(1, 1, 10, "abc"),
      training(2, 8, 12, "abc"),
      training(3, 15, 14.4, "abc"),
      training(4, 22, 17.28, "abc"),
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].muscleSignature, "abc");
    assert.equal(result[0].analysis.verdict, "growth");
    closeTo(result[0].analysis.deltas[0]!, 20);
    closeTo(result[0].lastDelta!, 20);
  });

  it("плато like-for-like", () => {
    const result = detectTrainingPlateau([
      training(1, 1, 10, "abc"),
      training(2, 8, 10, "abc"),
      training(3, 15, 10, "abc"),
      training(4, 22, 10, "abc"),
    ]);
    assert.equal(result[0].analysis.verdict, "plateau");
    closeTo(result[0].analysis.deltas[0]!, 0);
  });

  it("регресс like-for-like", () => {
    const result = detectTrainingPlateau([
      training(1, 1, 20, "abc"),
      training(2, 8, 18, "abc"),
      training(3, 15, 16, "abc"),
      training(4, 22, 14, "abc"),
    ]);
    assert.equal(result[0].analysis.verdict, "regression");
    closeTo(result[0].analysis.deltas[0]!, -10);
  });

  it("группирует по подписи мышц", () => {
    const result = detectTrainingPlateau([
      training(1, 1, 10, "abc"),
      training(2, 8, 12, "abc"),
      training(3, 1, 10, "xyz"),
      training(4, 8, 8, "xyz"),
    ]);
    assert.equal(result.length, 2);
    const abc = result.find((item) => item.muscleSignature === "abc");
    const xyz = result.find((item) => item.muscleSignature === "xyz");
    assert.equal(abc?.analysis.verdict, "growth");
    closeTo(xyz?.analysis.deltas[0] ?? null, -20);
  });
});
