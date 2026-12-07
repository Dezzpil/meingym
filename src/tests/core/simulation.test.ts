import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Purpose } from "@prisma/client";
import {
  previewTraining,
  simulateNextProgression,
  type ProgressionAction,
  type PreviewExerciseInput,
} from "@/core/simulation";

const STRENGTH = "STRENGTH" as Purpose;
const MASS = "MASS" as Purpose;
const LOSS = "LOSS" as Purpose;

const barbell: ProgressionAction = {
  rig: "BARBELL",
  bigCount: false,
  oneDumbbell: false,
  isDurationBased: false,
  durationParamLabel: null,
};

const bodyweight: ProgressionAction = {
  ...barbell,
  rig: "OTHER",
};

const duration: ProgressionAction = {
  ...bodyweight,
  isDurationBased: true,
  durationParamLabel: null,
};

const durationWithParam: ProgressionAction = {
  ...duration,
  durationParamLabel: "Скорость",
};

/** Все веса должны лежать на шаге оборудования. */
function assertOnStep(weights: number[], step = 2.5) {
  for (const weight of weights) {
    const steps = weight / step;
    assert.ok(
      Math.abs(steps - Math.round(steps)) < 1e-6,
      `вес ${weight} не кратен шагу ${step}`,
    );
  }
}

function previewExercise(
  overrides: Partial<PreviewExerciseInput> = {},
): PreviewExerciseInput {
  return {
    actionId: 1,
    title: "Жим лёжа",
    action: { base: 2, rig: "BARBELL", isDurationBased: false },
    purpose: STRENGTH,
    sets: [
      { weight: 60, count: 5 },
      { weight: 70, count: 3 },
    ],
    agony: [{ groupId: 1, sizeFactor: 1 }],
    synergy: [{ groupId: 2, sizeFactor: 0.5 }],
    ...overrides,
  };
}

describe("simulateNextProgression()", () => {
  it("отказывает, если выполнений нет", () => {
    const result = simulateNextProgression({
      action: barbell,
      purpose: STRENGTH,
      planned: [{ weight: 60, count: 5 }],
      executed: [],
    });

    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /Нет выполненных подходов/);
  });

  it("отказывает, если все подходы без нагрузки", () => {
    const result = simulateNextProgression({
      action: barbell,
      purpose: STRENGTH,
      planned: [{ weight: 60, count: 5 }],
      executed: [
        { weight: 0, count: 0 },
        { weight: 60, count: 0 },
      ],
    });

    assert.equal(result.ok, false);
  });

  it("считает силовую лестницу по одной точке истории", () => {
    // последняя тренировка: 4 рабочих подхода, последний — на 1 раз
    const result = simulateNextProgression({
      action: barbell,
      purpose: STRENGTH,
      planned: [
        { weight: 60, count: 5 },
        { weight: 70, count: 5 },
        { weight: 80, count: 5 },
        { weight: 90, count: 5 },
      ],
      executed: [
        { weight: 80, count: 5 },
        { weight: 85, count: 3 },
        { weight: 90, count: 2 },
        { weight: 95, count: 1 },
      ],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.strategy, "strength");
    // подготовительные + рабочие подходы
    assert.equal(result.sets.length, 6);
    assertOnStep(result.sets.map((set) => set.weight));
    assert.equal(
      result.sets[0].weight < result.sets[result.sets.length - 1].weight,
      true,
      "веса идут лестницей вверх",
    );
    assert.equal(result.sets[result.sets.length - 1].count, 1);
    assert.deepEqual(
      result.sets.map((set) => set.priority),
      [0, 1, 2, 3, 4, 5],
    );
  });

  it("на массу добавляет дроп-сет и поднимает вес", () => {
    const result = simulateNextProgression({
      action: barbell,
      purpose: MASS,
      planned: [{ weight: 40, count: 12 }],
      executed: [
        { weight: 40, count: 12 },
        { weight: 40, count: 12 },
        { weight: 40, count: 12 },
        { weight: 40, count: 12 },
      ],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.strategy, "mass");
    assert.equal(result.sets.length, 5); // 4 рабочих + дроп-сет
    assertOnStep(result.sets.map((set) => set.weight));
    assert.equal(
      Math.max(...result.sets.map((set) => set.weight)) > 40,
      true,
      "вес вырос",
    );
  });

  it("на снижение веса растёт количеством повторений", () => {
    const result = simulateNextProgression({
      action: barbell,
      purpose: LOSS,
      planned: [
        { weight: 10, count: 8 },
        { weight: 10, count: 8 },
        { weight: 10, count: 8 },
        { weight: 10, count: 8 },
        { weight: 10, count: 8 },
      ],
      executed: [
        { weight: 10, count: 12 },
        { weight: 10, count: 12 },
        { weight: 10, count: 12 },
      ],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.strategy, "loss");
    assert.equal(result.sets.length, 5);
    assert.deepEqual(
      result.sets.map((set) => set.count),
      [16, 16, 16, 16, 16],
    );
  });

  it("не берёт в прогрессию подходы с isBoost", () => {
    const result = simulateNextProgression({
      action: barbell,
      purpose: LOSS,
      planned: [
        { weight: 10, count: 8 },
        { weight: 10, count: 8 },
        { weight: 10, count: 8 },
        { weight: 10, count: 8, isBoost: true },
      ],
      executed: [{ weight: 10, count: 12 }],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.sets.length, 3);
  });

  it("duration-упражнение прогрессируется временем, а не весом", () => {
    const result = simulateNextProgression({
      action: duration,
      purpose: LOSS,
      planned: [
        { weight: 0, count: 30 },
        { weight: 0, count: 30 },
        { weight: 0, count: 30 },
      ],
      executed: [{ weight: 0, count: 60 }],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.strategy, "duration");
    assert.equal(result.sets.length, 3);
    // секунды в count, вес не растёт
    assert.deepEqual(
      result.sets.map((set) => set.count),
      [90, 90, 90],
    );
    assert.deepEqual(
      result.sets.map((set) => set.weight),
      [0, 0, 0],
    );
  });

  it("duration-упражнение на потолке повышает параметр сложности", () => {
    const result = simulateNextProgression({
      action: durationWithParam,
      purpose: LOSS,
      planned: [{ weight: 5, count: 600 }],
      executed: [{ weight: 5, count: 600 }],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.sets.length, 1);
    assert.equal(result.sets[0].weight, 6);
    assert.equal(result.sets[0].count, 540);
  });

  it("duration-упражнение без параметра на потолке добавляет подход", () => {
    const result = simulateNextProgression({
      action: duration,
      purpose: LOSS,
      planned: [
        { weight: 0, count: 600 },
        { weight: 0, count: 600 },
      ],
      executed: [{ weight: 0, count: 600 }],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.sets.length, 3);
  });
});

describe("previewTraining()", () => {
  it("отказывает без записи веса тела для упражнения со своим весом", () => {
    const result = previewTraining({
      exercises: [
        previewExercise({
          action: { base: 1.5, rig: "OTHER", isDurationBased: false },
          sets: [{ weight: 0, count: 10 }],
        }),
      ],
      userWeight: null,
    });

    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /веса тела/);
  });

  it("duration-упражнению вес тела не нужен", () => {
    const result = previewTraining({
      exercises: [
        previewExercise({
          action: { base: 1.5, rig: "OTHER", isDurationBased: true },
          purpose: LOSS,
          sets: [{ weight: 0, count: 60 }],
        }),
      ],
      userWeight: null,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    // цель нормализуется до LOSS, как при создании упражнения
    assert.equal(result.exercises[0].purpose, LOSS);
  });

  it("считает сложность, время, нагрузку и подпись", () => {
    const result = previewTraining({
      exercises: [previewExercise()],
      userWeight: 80,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.exercises.length, 1);
    assert.equal(result.exercises[0].setsCount, 2);
    assert.equal(result.timeScoreInMins, 10); // 2 подхода × 5 мин на силу
    assert.equal(result.timeScoreInSecs, 600);
    assert.ok(result.difficultyScore > 0);
    assert.ok(result.muscleSignature);

    // сумма нагрузки по группам равна сложности тренировки
    const planned = result.groupLoads.reduce(
      (sum, group) => sum + group.planned,
      0,
    );
    assert.ok(Math.abs(planned - result.difficultyScore) < 0.001);

    // выполненной части в предпросмотре нет
    assert.equal(
      result.groupLoads.every((group) => group.executed === 0),
      true,
    );
  });

  it("подпись не зависит от порядка упражнений и групп", () => {
    const first = previewTraining({
      exercises: [
        previewExercise({ agony: [{ groupId: 1, sizeFactor: 1 }] }),
        previewExercise({
          actionId: 2,
          agony: [{ groupId: 2, sizeFactor: 0.8 }],
          synergy: [],
        }),
      ],
      userWeight: 80,
    });
    const second = previewTraining({
      exercises: [
        previewExercise({
          actionId: 2,
          agony: [{ groupId: 2, sizeFactor: 0.8 }],
          synergy: [],
        }),
        previewExercise({ agony: [{ groupId: 1, sizeFactor: 1 }] }),
      ],
      userWeight: 80,
    });

    assert.equal(first.ok && second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(first.muscleSignature, second.muscleSignature);
  });

  it("пустой план даёт нулевую сложность и подпись null", () => {
    const result = previewTraining({ exercises: [], userWeight: 80 });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.difficultyScore, 0);
    assert.equal(result.timeScoreInMins, 0);
    assert.equal(result.muscleSignature, null);
    assert.deepEqual(result.groupLoads, []);
  });

  it("разные цели дают разную сложность одного и того же плана", () => {
    const strength = previewTraining({
      exercises: [previewExercise()],
      userWeight: 80,
    });
    const mass = previewTraining({
      exercises: [previewExercise({ purpose: MASS })],
      userWeight: 80,
    });

    assert.equal(strength.ok && mass.ok, true);
    if (!strength.ok || !mass.ok) return;
    assert.notEqual(strength.difficultyScore, mass.difficultyScore);
  });
});
