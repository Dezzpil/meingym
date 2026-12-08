import { assert } from "chai";
import { describe, it } from "node:test";
import type { PlanSlotStatus } from "@prisma/client";
import { prisma } from "@/tools/db";
import {
  computePlanReview,
  computeSlotStats,
  previewPlan,
  resolveSlotState,
  targetUnit,
  type PlanSlotState,
  type PlanTargetRef,
} from "@/core/planReview";
import { startOfUtcDay } from "@/core/planSchedule";

const NOW = new Date("2026-10-15T12:00:00Z");
const TODAY = startOfUtcDay(NOW);

function slot(
  overrides: {
    status?: PlanSlotStatus;
    plannedTo?: Date;
    training?: { startedAt: Date | null; completedAt: Date | null } | null;
  } = {},
) {
  return {
    status: overrides.status ?? ("PLANNED" as PlanSlotStatus),
    plannedTo: overrides.plannedTo ?? new Date("2026-10-20T10:00:00Z"),
    training: overrides.training ?? null,
  };
}

function stateOf(
  overrides: Parameters<typeof slot>[0] = {},
  todayStart: Date = TODAY,
): PlanSlotState {
  return resolveSlotState(slot(overrides), todayStart);
}

describe("targetUnit", () => {
  it("вес и результат упражнения — кг", () => {
    assert.equal(targetUnit({ kind: "EXERCISE_RESULT" }), "кг");
    assert.equal(targetUnit({ kind: "BODY_WEIGHT" }), "кг");
  });

  it("score упражнения — score", () => {
    assert.equal(targetUnit({ kind: "EXERCISE_SCORE" }), "score");
  });

  it("приверженность — проценты", () => {
    assert.equal(targetUnit({ kind: "ADHERENCE" }), "%");
  });

  it("нагрузка по группе — единиц в неделю", () => {
    assert.equal(targetUnit({ kind: "MUSCLE_LOAD" }), "ед./нед");
  });

  it("рекорд веса — кг, рекорд тоннажа — кг×повт", () => {
    assert.equal(
      targetUnit({ kind: "RECORD", recordType: "MAX_WEIGHT" }),
      "кг",
    );
    assert.equal(
      targetUnit({ kind: "RECORD", recordType: "MAX_VOLUME" }),
      "кг×повт",
    );
  });

  it("число тренировок — тренировок", () => {
    assert.equal(targetUnit({ kind: "TRAINING_COUNT" }), "тренировок");
  });

  it("единица не зависит от остальных полей таргета", () => {
    const ref: PlanTargetRef = {
      kind: "EXERCISE_RESULT",
      actionId: 5,
      purpose: "STRENGTH",
    };
    assert.equal(targetUnit(ref), "кг");
  });
});

describe("resolveSlotState", () => {
  it("явный пропуск — skipped, даже если тренировка есть", () => {
    assert.equal(stateOf({ status: "SKIPPED" }), "skipped");
    assert.equal(
      stateOf({
        status: "SKIPPED",
        training: {
          startedAt: new Date("2026-10-10T10:00:00Z"),
          completedAt: new Date("2026-10-10T11:00:00Z"),
        },
      }),
      "skipped",
    );
  });

  it("завершённая тренировка — done", () => {
    assert.equal(
      stateOf({
        status: "MATERIALIZED",
        plannedTo: new Date("2026-10-01T10:00:00Z"),
        training: {
          startedAt: new Date("2026-10-01T10:00:00Z"),
          completedAt: new Date("2026-10-01T11:00:00Z"),
        },
      }),
      "done",
    );
  });

  it("завершённая без старта — всё равно done", () => {
    assert.equal(
      stateOf({
        status: "MATERIALIZED",
        training: {
          startedAt: null,
          completedAt: new Date("2026-10-01T11:00:00Z"),
        },
      }),
      "done",
    );
  });

  it("начатая и не завершённая — active", () => {
    assert.equal(
      stateOf({
        status: "MATERIALIZED",
        plannedTo: new Date("2026-10-01T10:00:00Z"),
        training: {
          startedAt: new Date("2026-10-01T10:05:00Z"),
          completedAt: null,
        },
      }),
      "active",
    );
  });

  it("тренировка без старта — planned, даже если дата прошла", () => {
    assert.equal(
      stateOf({
        status: "MATERIALIZED",
        plannedTo: new Date("2026-10-01T10:00:00Z"),
        training: { startedAt: null, completedAt: null },
      }),
      "planned",
    );
  });

  it("слот без тренировки в будущем — planned", () => {
    assert.equal(stateOf({ plannedTo: new Date("2026-10-20T10:00:00Z") }), "planned");
  });

  it("слот без тренировки сегодня — ещё planned", () => {
    assert.equal(stateOf({ plannedTo: new Date("2026-10-15T18:00:00Z") }), "planned");
    assert.equal(stateOf({ plannedTo: new Date("2026-10-15T00:00:00Z") }), "planned");
  });

  it("слот без тренировки в прошлом — неявный пропуск", () => {
    assert.equal(stateOf({ plannedTo: new Date("2026-10-14T23:59:00Z") }), "missed");
    assert.equal(stateOf({ plannedTo: new Date("2026-10-01T10:00:00Z") }), "missed");
  });

  it("граница «дата прошла» — начало текущих суток в UTC", () => {
    const atMidnight = new Date("2026-10-15T00:00:00Z");

    assert.equal(stateOf({ plannedTo: atMidnight }, atMidnight), "planned");
    assert.equal(
      stateOf({ plannedTo: new Date("2026-10-14T23:59:59Z") }, atMidnight),
      "missed",
    );
  });
});

describe("computeSlotStats", () => {
  const moved = new Date("2026-10-01T10:00:00Z");

  function stat(
    state: PlanSlotState,
    movedFrom: Date | null = null,
  ): { state: PlanSlotState; movedFrom: Date | null } {
    return { state, movedFrom };
  }

  it("пустой план — нули и null-ставка", () => {
    const stats = computeSlotStats([]);

    assert.equal(stats.total, 0);
    assert.equal(stats.completed, 0);
    assert.equal(stats.active, 0);
    assert.equal(stats.planned, 0);
    assert.equal(stats.missed, 0);
    assert.equal(stats.skipped, 0);
    assert.equal(stats.moved, 0);
    assert.isNull(stats.adherenceRate);
  });

  it("считает слоты по состояниям", () => {
    const stats = computeSlotStats([
      stat("done"),
      stat("done"),
      stat("active"),
      stat("planned"),
      stat("missed"),
      stat("skipped"),
    ]);

    assert.equal(stats.total, 6);
    assert.equal(stats.completed, 2);
    assert.equal(stats.active, 1);
    assert.equal(stats.planned, 1);
    assert.equal(stats.missed, 1);
    assert.equal(stats.skipped, 1);
  });

  it("перенесённые слоты считаются отдельно и не влияют на исход", () => {
    const stats = computeSlotStats([
      stat("done", moved),
      stat("missed", moved),
      stat("planned"),
    ]);

    assert.equal(stats.moved, 2);
    assert.equal(stats.total, 3);
    assert.closeTo(stats.adherenceRate as number, 0.5, 1e-9);
  });

  it("ставка — доля выполненных среди слотов с известным исходом", () => {
    const stats = computeSlotStats([
      stat("done"),
      stat("done"),
      stat("done"),
      stat("missed"),
      stat("skipped"),
      stat("active"),
      stat("planned"),
    ]);

    // исход известен у 5 слотов: 3 выполнено, 1 неявный пропуск, 1 явный
    assert.closeTo(stats.adherenceRate as number, 3 / 5, 1e-9);
  });

  it("активные и плановые слоты в знаменатель не входят", () => {
    const stats = computeSlotStats([stat("active"), stat("planned")]);

    assert.isNull(stats.adherenceRate);
  });

  it("только выполненные — ставка 1", () => {
    const stats = computeSlotStats([stat("done"), stat("done")]);

    assert.closeTo(stats.adherenceRate as number, 1, 1e-9);
  });

  it("только пропуски — ставка 0", () => {
    const stats = computeSlotStats([stat("missed"), stat("skipped")]);

    assert.closeTo(stats.adherenceRate as number, 0, 1e-9);
  });
});

describe("computePlanReview: сборка обзора на подменённом Prisma", () => {
  const userId = "test-user";
  const planId = 7;
  const startDate = new Date("2026-10-01T00:00:00Z");
  const endDate = new Date("2026-10-29T00:00:00Z");

  const originals = {
    planFindFirst: prisma.trainingPlan.findFirst,
    actionFindMany: prisma.action.findMany,
    muscleGroupFindMany: prisma.muscleGroup.findMany,
    weightFindFirst: prisma.weight.findFirst,
    trainingFindMany: prisma.training.findMany,
    trainingCount: prisma.training.count,
    executionAggregate: prisma.trainingExerciseExecution.aggregate,
    scoreFindMany: prisma.trainingExerciseScore.findMany,
    scoreFindFirst: prisma.trainingExerciseScore.findFirst,
    muscleLoadFindMany: prisma.trainingMuscleLoad.findMany,
    muscleLoadAggregate: prisma.trainingMuscleLoad.aggregate,
    recordAggregate: prisma.personalRecord.aggregate,
    checkupFindMany: prisma.checkup.findMany,
  };

  function stubPrisma() {
    (prisma.trainingPlan as any).findFirst = async () => ({
      id: planId,
      periodId: 3,
      goalText: "Жим 120 кг",
      status: "ACTIVE",
      durationWeeks: 4,
      startDate,
      endDate,
      trainingsPerWeek: 3,
      preferredDays: [1, 3, 5],
      preferredTime: "18:45",
      Targets: [
        {
          id: 1,
          kind: "EXERCISE_RESULT",
          actionId: 11,
          purpose: "STRENGTH",
          muscleGroupId: null,
          recordType: null,
          baselineValue: 100,
          targetValue: 120,
          unit: "кг",
          direction: "UP",
        },
        {
          id: 2,
          kind: "BODY_WEIGHT",
          actionId: null,
          purpose: null,
          muscleGroupId: null,
          recordType: null,
          baselineValue: 80,
          targetValue: 78,
          unit: "кг",
          direction: "DOWN",
        },
        {
          id: 3,
          kind: "RECORD",
          actionId: 11,
          purpose: "STRENGTH",
          muscleGroupId: null,
          recordType: "MAX_WEIGHT",
          baselineValue: 100,
          targetValue: 110,
          unit: "кг",
          direction: "UP",
        },
      ],
      Slots: [
        {
          id: 101,
          plannedTo: new Date("2026-10-02T18:45:00Z"),
          movedFrom: null,
          status: "MATERIALIZED",
          templateId: 5,
          Template: { id: 5, name: "Верх" },
          trainingId: 900,
          Training: {
            id: 900,
            plannedTo: new Date("2026-10-02T18:45:00Z"),
            startedAt: new Date("2026-10-02T18:50:00Z"),
            completedAt: new Date("2026-10-02T20:00:00Z"),
          },
          note: null,
        },
        {
          id: 102,
          plannedTo: new Date("2026-10-05T18:45:00Z"),
          movedFrom: new Date("2026-10-04T18:45:00Z"),
          status: "PLANNED",
          templateId: 5,
          Template: { id: 5, name: "Верх" },
          trainingId: null,
          Training: null,
          note: "перенос",
        },
        {
          id: 103,
          plannedTo: new Date("2026-10-07T18:45:00Z"),
          movedFrom: null,
          status: "SKIPPED",
          templateId: null,
          Template: null,
          trainingId: null,
          Training: null,
          note: null,
        },
        {
          id: 104,
          plannedTo: new Date("2026-10-21T18:45:00Z"),
          movedFrom: null,
          status: "PLANNED",
          templateId: 6,
          Template: { id: 6, name: "Низ" },
          trainingId: null,
          Training: null,
          note: null,
        },
      ],
      OptsChanges: [
        {
          changedAt: new Date("2026-10-01T09:00:00Z"),
          before: { massSetsCount: 4 },
          after: { massSetsCount: 5 },
        },
      ],
    });

    (prisma.action as any).findMany = async () => [
      { id: 11, title: "Жим лёжа", alias: null },
    ];
    (prisma.muscleGroup as any).findMany = async () => [];
    (prisma.weight as any).findFirst = async () => ({ value: 78.5 });
    (prisma.training as any).findMany = async () => [];
    (prisma.training as any).count = async () => 0;
    (prisma.trainingExerciseExecution as any).aggregate = async () => ({
      _max: { liftedWeight: 105 },
    });
    (prisma.trainingExerciseScore as any).findMany = async () => [];
    (prisma.trainingExerciseScore as any).findFirst = async () => null;
    (prisma.trainingMuscleLoad as any).findMany = async () => [];
    (prisma.trainingMuscleLoad as any).aggregate = async () => ({
      _sum: { executedLoad: 0 },
      _count: 0,
    });
    (prisma.personalRecord as any).aggregate = async () => ({
      _max: { value: null },
    });
    (prisma.checkup as any).findMany = async () => [];
  }

  function restorePrisma() {
    (prisma.trainingPlan as any).findFirst = originals.planFindFirst;
    (prisma.action as any).findMany = originals.actionFindMany;
    (prisma.muscleGroup as any).findMany = originals.muscleGroupFindMany;
    (prisma.weight as any).findFirst = originals.weightFindFirst;
    (prisma.training as any).findMany = originals.trainingFindMany;
    (prisma.training as any).count = originals.trainingCount;
    (prisma.trainingExerciseExecution as any).aggregate =
      originals.executionAggregate;
    (prisma.trainingExerciseScore as any).findMany = originals.scoreFindMany;
    (prisma.trainingExerciseScore as any).findFirst = originals.scoreFindFirst;
    (prisma.trainingMuscleLoad as any).findMany = originals.muscleLoadFindMany;
    (prisma.trainingMuscleLoad as any).aggregate =
      originals.muscleLoadAggregate;
    (prisma.personalRecord as any).aggregate = originals.recordAggregate;
    (prisma.checkup as any).findMany = originals.checkupFindMany;
  }

  it("собирает план, состояния слотов, статистику и сигналы", async () => {
    stubPrisma();
    try {
      const review = await computePlanReview(userId, planId, NOW);

      assert.equal(review.plan.id, planId);
      assert.equal(review.plan.periodId, 3);
      assert.equal(review.plan.durationWeeks, 4);
      assert.deepEqual(review.plan.preferredDays, [1, 3, 5]);
      assert.equal(review.plan.preferredTime, "18:45");

      assert.deepEqual(
        review.slots.map((slot) => slot.state),
        ["done", "missed", "skipped", "planned"],
      );
      assert.equal(review.slots[0].templateName, "Верх");
      assert.isNull(review.slots[2].templateName);
      assert.equal(review.slots[1].note, "перенос");

      assert.equal(review.stats.total, 4);
      assert.equal(review.stats.completed, 1);
      assert.equal(review.stats.missed, 1);
      assert.equal(review.stats.skipped, 1);
      assert.equal(review.stats.planned, 1);
      assert.equal(review.stats.moved, 1);
      assert.closeTo(review.stats.adherenceRate as number, 1 / 3, 1e-9);

      const [result, bodyWeight, record] = review.targets;
      assert.equal(result.label, "Жим лёжа — вес");
      assert.equal(result.unit, "кг");
      assert.equal(result.weekIndex, 3);
      assert.closeTo(result.expected, 115, 1e-9);
      assert.closeTo(result.fact as number, 105, 1e-9);
      assert.equal(result.status, "behind");

      assert.equal(bodyWeight.label, "Вес тела");
      assert.closeTo(bodyWeight.expected, 78.5, 1e-9);
      assert.equal(bodyWeight.status, "on_track");

      assert.equal(record.status, "no_data");
      assert.isNull(record.fact);

      assert.deepEqual(
        review.signals.map((signal) => signal.code),
        ["adherence_low", "slots_missed", "slots_moved", "targets_behind"],
      );

      assert.equal(review.optsChanges.length, 1);
      assert.deepEqual(review.optsChanges[0].before, { massSetsCount: 4 });
      assert.deepEqual(review.optsChanges[0].after, { massSetsCount: 5 });
    } finally {
      restorePrisma();
    }
  });

  it("план не найден — ошибка, а не пустой обзор", async () => {
    (prisma.trainingPlan as any).findFirst = async () => null;
    try {
      let message = "";
      try {
        await computePlanReview(userId, 999, NOW);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      assert.equal(message, "План не найден");
    } finally {
      restorePrisma();
    }
  });
});

describe("previewPlan: симуляция плана на подменённом Prisma", () => {
  const userId = "test-user";
  const planId = 7;

  const originals = {
    planFindFirst: prisma.trainingPlan.findFirst,
    actionFindMany: prisma.action.findMany,
    muscleGroupFindMany: prisma.muscleGroup.findMany,
    weightFindFirst: prisma.weight.findFirst,
    equipmentFindFirst: prisma.equipment.findFirst,
    massFindMany: prisma.actionMass.findMany,
    strengthFindMany: prisma.actionStrength.findMany,
    lossFindMany: prisma.actionLoss.findMany,
  };

  const benchAction = {
    id: 11,
    title: "Жим лёжа",
    alias: null,
    base: 2,
    rig: "BARBELL",
    require: "BENCH",
    isDurationBased: false,
    MusclesAgony: [{ Muscle: { groupId: 1, sizeFactor: 1 } }],
    MusclesSynergy: [],
  };

  function planWithSlots(slotDates: string[], actionId = 11) {
    return {
      id: planId,
      Slots: slotDates.map((iso, index) => ({
        id: 200 + index,
        plannedTo: new Date(iso),
        Template: {
          id: 5,
          name: "Верх",
          Exercises: [{ actionId, purpose: "STRENGTH" }],
        },
      })),
    };
  }

  function stub(overrides: {
    plan?: unknown;
    actions?: unknown[];
    equipment?: unknown;
    strength?: unknown[];
  } = {}) {
    (prisma.trainingPlan as any).findFirst = async () =>
      overrides.plan ??
      planWithSlots(["2026-10-02T18:00:00Z", "2026-10-03T18:00:00Z"]);
    (prisma.action as any).findMany = async () =>
      overrides.actions ?? [benchAction];
    (prisma.muscleGroup as any).findMany = async () => [
      { id: 1, title: "Грудь" },
    ];
    (prisma.weight as any).findFirst = async () => ({ value: 80 });
    (prisma.equipment as any).findFirst = async () =>
      overrides.equipment === undefined
        ? {
            id: 1,
            name: "Зал",
            Rigs: [
              { type: "BARBELL", minWeight: 20, step: 5, maxWeight: 200 },
            ],
            Requires: [{ type: "BENCH" }],
          }
        : overrides.equipment;
    (prisma.actionMass as any).findMany = async () => [];
    (prisma.actionStrength as any).findMany = async () =>
      overrides.strength ?? [
        {
          actionId: 11,
          CurrentApproachGroup: {
            Approaches: [
              { weight: 60, count: 5 },
              { weight: 70, count: 3 },
            ],
          },
        },
      ];
    (prisma.actionLoss as any).findMany = async () => [];
  }

  function restore() {
    (prisma.trainingPlan as any).findFirst = originals.planFindFirst;
    (prisma.action as any).findMany = originals.actionFindMany;
    (prisma.muscleGroup as any).findMany = originals.muscleGroupFindMany;
    (prisma.weight as any).findFirst = originals.weightFindFirst;
    (prisma.equipment as any).findFirst = originals.equipmentFindFirst;
    (prisma.actionMass as any).findMany = originals.massFindMany;
    (prisma.actionStrength as any).findMany = originals.strengthFindMany;
    (prisma.actionLoss as any).findMany = originals.lossFindMany;
  }

  it("считает нагрузку, время и конфликты по плановым датам", async () => {
    stub();
    try {
      const preview = await previewPlan(userId, planId);

      assert.equal(preview.planId, planId);
      assert.equal(preview.totalTrainings, 2);
      assert.equal(preview.slots.length, 2);
      assert.equal(preview.slots[0].templateName, "Верх");
      assert.deepEqual(preview.slots[0].exercises, [
        { actionId: 11, title: "Жим лёжа", purpose: "STRENGTH" },
      ]);

      assert.equal(preview.loadByGroup.length, 1);
      assert.equal(preview.loadByGroup[0].muscleGroupId, 1);
      assert.equal(preview.loadByGroup[0].title, "Грудь");
      assert.isAbove(preview.loadByGroup[0].plannedLoad, 0);

      // слоты через сутки на одну группу — конфликт восстановления
      assert.equal(preview.recoveryConflicts, 1);
      assert.isNotNull(preview.timeEstimateMins);
      assert.isAbove(preview.timeEstimateMins as number, 0);
      assert.deepEqual(preview.equipmentIssues, []);
      assert.deepEqual(preview.warnings, []);
    } finally {
      restore();
    }
  });

  it("далеко разнесённые слоты не дают конфликтов", async () => {
    stub({
      plan: planWithSlots(["2026-10-02T18:00:00Z", "2026-10-06T18:00:00Z"]),
    });
    try {
      const preview = await previewPlan(userId, planId);

      assert.equal(preview.recoveryConflicts, 0);
    } finally {
      restore();
    }
  });

  it("вес вне диапазона набора — нарушение по оборудованию", async () => {
    stub({
      equipment: {
        id: 1,
        name: "Зал",
        Rigs: [{ type: "BARBELL", minWeight: 80, step: 5, maxWeight: 200 }],
        Requires: [{ type: "BENCH" }],
      },
    });
    try {
      const preview = await previewPlan(userId, planId);

      assert.equal(preview.equipmentIssues.length, 1);
      assert.equal(preview.equipmentIssues[0].actionId, 11);
      assert.equal(preview.equipmentIssues[0].title, "Жим лёжа");
      assert.equal(preview.equipmentIssues[0].issues.length, 2);
    } finally {
      restore();
    }
  });

  it("нет набора оборудования — предупреждение без нарушений", async () => {
    stub({ equipment: null });
    try {
      const preview = await previewPlan(userId, planId);

      assert.deepEqual(preview.equipmentIssues, []);
      assert.equal(preview.warnings.length, 1);
      assert.include(preview.warnings[0], "оборудования");
    } finally {
      restore();
    }
  });

  it("недоступное упражнение — предупреждение, слот остаётся в составе", async () => {
    stub({
      plan: planWithSlots(["2026-10-02T18:00:00Z"], 99),
      actions: [],
    });
    try {
      const preview = await previewPlan(userId, planId);

      assert.equal(preview.slots[0].exercises[0].actionId, 99);
      assert.include(preview.slots[0].exercises[0].title, "99");
      assert.isTrue(
        preview.warnings.some((warning) => warning.includes("недоступно")),
      );
      assert.deepEqual(preview.loadByGroup, []);
      assert.isNull(preview.timeEstimateMins);
    } finally {
      restore();
    }
  });

  it("нет текущего плана подходов — предупреждение и нулевая нагрузка", async () => {
    stub({ strength: [] });
    try {
      const preview = await previewPlan(userId, planId);

      assert.isTrue(
        preview.warnings.some((warning) =>
          warning.includes("нет текущего плана подходов"),
        ),
      );
      assert.deepEqual(preview.loadByGroup, []);
      assert.isNull(preview.timeEstimateMins);
    } finally {
      restore();
    }
  });

  it("пустой план — предупреждение о слотах", async () => {
    stub({ plan: { id: planId, Slots: [] } });
    try {
      const preview = await previewPlan(userId, planId);

      assert.equal(preview.totalTrainings, 0);
      assert.deepEqual(preview.slots, []);
      assert.isTrue(preview.warnings.some((warning) => warning.includes("нет слотов")));
    } finally {
      restore();
    }
  });
});
