import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ActionRequire, ActionRig } from "@prisma/client";
import {
  validatePlanAgainstEquipment,
  type EquipmentSet,
  type PlanExercise,
} from "@/core/equipmentConstraints";

const gym: EquipmentSet = {
  rigs: [
    { type: ActionRig.BARBELL, minWeight: 10, step: 5, maxWeight: 200 },
    { type: ActionRig.DUMBBELL, minWeight: 5, step: 2.5, maxWeight: 50 },
  ],
  requires: [ActionRequire.BENCH, ActionRequire.UPBAR],
};

function barbellExercise(
  overrides: Partial<PlanExercise> = {},
): PlanExercise {
  return {
    actionId: 1,
    title: "Жим лёжа",
    rig: ActionRig.BARBELL,
    require: ActionRequire.BENCH,
    sets: [{ weight: 60, count: 5 }],
    ...overrides,
  };
}

describe("validatePlanAgainstEquipment()", () => {
  it("пропускает план, который укладывается в зал", () => {
    const result = validatePlanAgainstEquipment([barbellExercise()], gym);

    assert.equal(result.ok, true);
    assert.deepEqual(result.violations, []);
    assert.equal(result.checkedExercises, 1);
    assert.equal(result.checkedSets, 1);
  });

  it("ловит отсутствующий снаряд", () => {
    const result = validatePlanAgainstEquipment(
      [barbellExercise({ rig: ActionRig.KETTLEBELL, require: ActionRequire.NONE })],
      gym,
    );

    assert.equal(result.ok, false);
    assert.equal(result.violations.length, 1);
    assert.equal(result.violations[0].code, "MISSING_RIG");
    assert.equal(result.violations[0].actionId, 1);
    assert.equal(result.violations[0].setIndex, null);
    assert.equal(result.violations[0].details.rig, ActionRig.KETTLEBELL);
  });

  it("ловит отсутствующее требование", () => {
    const result = validatePlanAgainstEquipment(
      [barbellExercise({ require: ActionRequire.SIMULATOR })],
      gym,
    );

    assert.equal(result.ok, false);
    assert.equal(result.violations[0].code, "MISSING_REQUIRE");
    assert.equal(
      result.violations[0].details.require,
      ActionRequire.SIMULATOR,
    );
  });

  it("собственный вес и требование «ничего» не нуждаются в оборудовании", () => {
    const result = validatePlanAgainstEquipment(
      [
        barbellExercise({
          rig: ActionRig.OTHER,
          require: ActionRequire.NONE,
          sets: [{ weight: 0, count: 12 }],
        }),
      ],
      gym,
    );

    assert.equal(result.ok, true);
    assert.equal(result.checkedSets, 0);
  });

  it("ловит вес ниже минимального", () => {
    const result = validatePlanAgainstEquipment(
      [barbellExercise({ sets: [{ weight: 5, count: 5 }] })],
      gym,
    );

    assert.equal(result.ok, false);
    assert.equal(result.violations[0].code, "WEIGHT_BELOW_MIN");
    assert.equal(result.violations[0].setIndex, 0);
    assert.equal(result.violations[0].details.minWeight, 10);
  });

  it("ловит вес выше максимального", () => {
    const result = validatePlanAgainstEquipment(
      [
        barbellExercise({
          rig: ActionRig.DUMBBELL,
          sets: [{ weight: 55, count: 5 }],
        }),
      ],
      gym,
    );

    assert.equal(result.ok, false);
    assert.equal(result.violations[0].code, "WEIGHT_ABOVE_MAX");
    assert.equal(result.violations[0].details.maxWeight, 50);
  });

  it("ловит вес вне шага диска", () => {
    const result = validatePlanAgainstEquipment(
      [barbellExercise({ sets: [{ weight: 62.5, count: 5 }] })],
      gym,
    );

    assert.equal(result.ok, false);
    assert.equal(result.violations.length, 1);
    assert.equal(result.violations[0].code, "WEIGHT_OFF_STEP");
    assert.equal(result.violations[0].details.step, 5);
    assert.equal(result.violations[0].details.weight, 62.5);
  });

  it("вес на границах диапазона и на шаге допустим", () => {
    const result = validatePlanAgainstEquipment(
      [
        barbellExercise({
          sets: [
            { weight: 10, count: 5 },
            { weight: 200, count: 1 },
          ],
        }),
      ],
      gym,
    );

    assert.equal(result.ok, true);
  });

  it("у duration-упражнения вес не проверяется", () => {
    const result = validatePlanAgainstEquipment(
      [
        barbellExercise({
          rig: ActionRig.DUMBBELL,
          isDurationBased: true,
          sets: [{ weight: 12, count: 60 }], // параметр сложности, а не вес
        }),
      ],
      gym,
    );

    assert.equal(result.ok, true);
    assert.equal(result.checkedSets, 0);
  });

  it("пустой набор оборудования отклоняет всё, кроме собственного веса", () => {
    const result = validatePlanAgainstEquipment(
      [
        barbellExercise(),
        barbellExercise({
          actionId: 2,
          rig: ActionRig.OTHER,
          require: ActionRequire.NONE,
          sets: [],
        }),
      ],
      { rigs: [], requires: [] },
    );

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      ["MISSING_RIG", "MISSING_REQUIRE"],
    );
    assert.deepEqual(
      result.violations.map((violation) => violation.actionId),
      [1, 1],
    );
  });

  it("собирает нарушения по всем подходам и упражнениям", () => {
    const result = validatePlanAgainstEquipment(
      [
        barbellExercise({
          sets: [
            { weight: 5, count: 5 },
            { weight: 62.5, count: 5 },
            { weight: 60, count: 5 },
          ],
        }),
        barbellExercise({
          actionId: 2,
          rig: ActionRig.BLOCKS,
          require: ActionRequire.SIMULATOR,
          sets: [{ weight: 20, count: 5 }],
        }),
      ],
      gym,
    );

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      ["WEIGHT_BELOW_MIN", "WEIGHT_OFF_STEP", "MISSING_RIG", "MISSING_REQUIRE"],
    );
    assert.deepEqual(
      result.violations.map((violation) => violation.setIndex),
      [0, 1, null, null],
    );
    assert.equal(result.checkedExercises, 2);
    // веса второго упражнения не проверяются: снаряда нет в наборе
    assert.equal(result.checkedSets, 3);
  });
});
