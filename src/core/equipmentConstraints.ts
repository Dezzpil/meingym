import { ActionRequire, ActionRig } from "@prisma/client";
import type { SetData } from "@/core/types";

/**
 * Проверка плана против набора оборудования. До сих пор `createExercise` не
 * проверял, что у пользователя есть нужный снаряд и что веса попадают в
 * диапазон зала — для планов от агента это обязательная проверка.
 */

export type EquipmentRigConstraint = {
  type: ActionRig;
  minWeight: number;
  step: number;
  maxWeight: number;
};

export type EquipmentSet = {
  rigs: EquipmentRigConstraint[];
  requires: ActionRequire[];
};

export type PlanExercise = {
  actionId: number;
  title?: string | null;
  rig: ActionRig;
  require: ActionRequire;
  isDurationBased?: boolean;
  sets: SetData[];
};

export type EquipmentViolationCode =
  | "MISSING_RIG"
  | "MISSING_REQUIRE"
  | "WEIGHT_BELOW_MIN"
  | "WEIGHT_ABOVE_MAX"
  | "WEIGHT_OFF_STEP";

export type EquipmentViolation = {
  code: EquipmentViolationCode;
  actionId: number;
  title: string | null;
  message: string;
  /** Индекс подхода; null — нарушение относится к упражнению целиком */
  setIndex: number | null;
  details: {
    rig?: ActionRig;
    require?: ActionRequire;
    weight?: number;
    minWeight?: number;
    maxWeight?: number;
    step?: number;
  };
};

export type PlanValidationResult = {
  ok: boolean;
  violations: EquipmentViolation[];
  checkedExercises: number;
  checkedSets: number;
};

/**
 * Собственный вес и требование «ничего» не нуждаются в оборудовании — так же,
 * как в поиске упражнений для тренировки (`src/app/trainings/[id]/page.tsx`).
 */
export const IMPLICIT_RIGS: ActionRig[] = [ActionRig.OTHER];
export const IMPLICIT_REQUIRES: ActionRequire[] = [ActionRequire.NONE];

const STEP_EPSILON = 1e-6;

function violation(
  exercise: PlanExercise,
  code: EquipmentViolationCode,
  message: string,
  setIndex: number | null,
  details: EquipmentViolation["details"] = {},
): EquipmentViolation {
  return {
    code,
    actionId: exercise.actionId,
    title: exercise.title ?? null,
    message,
    setIndex,
    details,
  };
}

function isOffStep(weight: number, minWeight: number, step: number): boolean {
  if (step <= 0) return false;
  const steps = (weight - minWeight) / step;
  return Math.abs(steps - Math.round(steps)) > STEP_EPSILON;
}

/**
 * Вес проверяется только там, где он действительно вес снаряда: у упражнений
 * «на длительность» в weight лежит параметр сложности (скорость, наклон),
 * а у собственного веса — добавка к весу тела.
 */
export function validatePlanAgainstEquipment(
  plan: PlanExercise[],
  equipment: EquipmentSet,
): PlanValidationResult {
  const violations: EquipmentViolation[] = [];
  let checkedSets = 0;

  for (const exercise of plan) {
    const rig = equipment.rigs.find((item) => item.type === exercise.rig);

    if (!rig && !IMPLICIT_RIGS.includes(exercise.rig)) {
      violations.push(
        violation(
          exercise,
          "MISSING_RIG",
          `В наборе оборудования нет снаряда ${exercise.rig}`,
          null,
          { rig: exercise.rig },
        ),
      );
    }

    if (
      !equipment.requires.includes(exercise.require) &&
      !IMPLICIT_REQUIRES.includes(exercise.require)
    ) {
      violations.push(
        violation(
          exercise,
          "MISSING_REQUIRE",
          `В наборе оборудования нет требования ${exercise.require}`,
          null,
          { require: exercise.require },
        ),
      );
    }

    if (!rig || exercise.isDurationBased) continue;

    exercise.sets.forEach((set, index) => {
      checkedSets += 1;
      const details = {
        rig: exercise.rig,
        weight: set.weight,
        minWeight: rig.minWeight,
        maxWeight: rig.maxWeight,
        step: rig.step,
      };

      if (set.weight < rig.minWeight) {
        violations.push(
          violation(
            exercise,
            "WEIGHT_BELOW_MIN",
            `Вес ${set.weight} меньше минимального ${rig.minWeight} для ${exercise.rig}`,
            index,
            details,
          ),
        );
        return;
      }

      if (set.weight > rig.maxWeight) {
        violations.push(
          violation(
            exercise,
            "WEIGHT_ABOVE_MAX",
            `Вес ${set.weight} больше максимального ${rig.maxWeight} для ${exercise.rig}`,
            index,
            details,
          ),
        );
        return;
      }

      if (isOffStep(set.weight, rig.minWeight, rig.step)) {
        violations.push(
          violation(
            exercise,
            "WEIGHT_OFF_STEP",
            `Вес ${set.weight} не попадает в шаг ${rig.step} от ${rig.minWeight} для ${exercise.rig}`,
            index,
            details,
          ),
        );
      }
    });
  }

  return {
    ok: violations.length === 0,
    violations,
    checkedExercises: plan.length,
    checkedSets,
  };
}
