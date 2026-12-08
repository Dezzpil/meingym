import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";

type Call = { method: string; args: any };

const calls: Call[] = [];
const record = (method: string, args: any) => calls.push({ method, args });
const called = (method: string) =>
  calls.filter((call) => call.method === method).map((call) => call.args);

const base = new Date();
const at = (offsetDays: number, hour = 18) => {
  const shifted = new Date(base.getTime() + offsetDays * 86400000);
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      hour,
      0,
      0,
    ),
  );
};

const slot = (
  id: number,
  plannedTo: Date,
  status: string,
  templateId: number | null,
) => ({ id, plannedTo, movedFrom: null, status, templateId, trainingId: null, note: null });

const templates = [
  {
    id: 5,
    planId: 7,
    name: "Силовая А",
    focus: null,
    Exercises: [
      { id: 1, templateId: 5, actionId: 101, purpose: "STRENGTH", priority: 0 },
      { id: 2, templateId: 5, actionId: 102, purpose: "MASS", priority: 1 },
    ],
  },
  { id: 6, planId: 7, name: "Пустая", focus: null, Exercises: [] },
];

let state = { plan: null as any };

function reset(): void {
  calls.length = 0;
  nextTrainingId = 900;
  nextExerciseId = 1000;
  state = {
    plan: {
      id: 7,
      userId: "u1",
      periodId: 3,
      status: "ACTIVE",
      goalText: "Жим 100 кг",
      durationWeeks: 4,
      startDate: at(-10, 0),
      endDate: at(30, 0),
      trainingsPerWeek: 3,
      preferredDays: [1, 3, 5],
      preferredTime: "18:00",
      progressionOpts: null,
      Slots: [
        slot(11, at(2), "PLANNED", 5),
        slot(12, at(3), "PLANNED", 6),
        slot(13, at(4), "PLANNED", 99),
        slot(14, at(5), "SKIPPED", 5),
        slot(15, at(6), "MATERIALIZED", 5),
        slot(16, at(-2), "PLANNED", 5),
      ],
      Templates: templates,
      Targets: [],
      OptsChanges: [],
    },
  };
}

let nextTrainingId = 900;
let nextExerciseId = 1000;

const tx = {
  training: {
    create: async (args: any) => {
      record("tx.training.create", args);
      return { id: nextTrainingId++ };
    },
  },
  planSlot: {
    update: async (args: any) => {
      record("tx.planSlot.update", args);
      const target = state.plan.Slots.find(
        (item: any) => item.id === args.where.id,
      );
      Object.assign(target, args.data);
      return target;
    },
  },
};

const prisma = {
  trainingPlan: {
    findFirst: async (args: any) => {
      record("prisma.trainingPlan.findFirst", args);
      return state.plan;
    },
  },
  trainingPeriod: {
    findFirst: async () => ({ id: 3, isCurrent: true }),
  },
  equipment: {
    findFirst: async () => ({ id: 5, name: "Домашний" }),
  },
  $transaction: async (cb: any) => cb(tx),
};

describe("Материализация слотов плана", () => {
  let materialize: (
    userId: string,
    planId: number,
    window?: { from?: Date; to?: Date },
  ) => Promise<any>;

  // mock.module — экспериментальный API Node, его нет в установленных типах node:test.
  const mockModule = (
    specifier: string,
    namedExports: Record<string, unknown>,
  ) =>
    (
      mock as unknown as {
        module: (
          specifier: string,
          options: { namedExports: Record<string, unknown> },
        ) => void;
      }
    ).module(specifier, { namedExports });

  before(async () => {
    reset();
    mockModule("@/tools/db", { prisma });
    mockModule("@/core/exercises", {
      createExercise: async (
        trainingId: number,
        actionId: number,
        purpose: string,
        userId: string,
      ) => {
        record("createExercise", { trainingId, actionId, purpose, userId });
        return { id: nextExerciseId++ };
      },
    });
    mockModule("@/core/trainingRecompute", {
      ensureWarmUp: async (trainingId: number) => {
        record("ensureWarmUp", { trainingId });
      },
      recomputeTraining: async (
        _tx: unknown,
        trainingId: number,
        exerciseIds: number[],
      ) => {
        record("recomputeTraining", { trainingId, exerciseIds });
        return 42.5;
      },
      scoreTrainingTime: async (trainingId: number) => {
        record("scoreTrainingTime", { trainingId });
      },
    });

    const plan = await import("@/core/plan");
    materialize = plan.materializePlanSlots;
  });

  after(() => {
    mock.restoreAll();
  });

  it("создаёт тренировку в периоде плана и привязывает слот", async () => {
    reset();
    const result = await materialize("u1", 7);

    assert.equal(result.created.length, 1);
    assert.deepEqual(result.created[0], {
      slotId: 11,
      trainingId: 900,
      plannedTo: at(2),
      difficultyScore: 42.5,
    });

    const [training] = called("tx.training.create");
    assert.deepEqual(training.data, {
      plannedTo: at(2),
      userId: "u1",
      periodId: 3,
      equipmentId: 5,
    });

    const [slotUpdate] = called("tx.planSlot.update");
    assert.deepEqual(slotUpdate, {
      where: { id: 11 },
      data: { status: "MATERIALIZED", trainingId: 900 },
    });

    assert.deepEqual(called("createExercise"), [
      { trainingId: 900, actionId: 101, purpose: "STRENGTH", userId: "u1" },
      { trainingId: 900, actionId: 102, purpose: "MASS", userId: "u1" },
    ]);
    assert.deepEqual(called("recomputeTraining"), [
      { trainingId: 900, exerciseIds: [1000, 1001] },
    ]);
    assert.deepEqual(called("ensureWarmUp"), [{ trainingId: 900 }]);
    assert.deepEqual(called("scoreTrainingTime"), [{ trainingId: 900 }]);
  });

  it("не материализует слоты без шаблона с упражнениями", async () => {
    reset();
    const result = await materialize("u1", 7);

    assert.deepEqual(
      result.skipped.map((item: any) => [item.slotId, item.reason]),
      [
        [12, "у слота нет шаблона с упражнениями"],
        [13, "у слота нет шаблона с упражнениями"],
      ],
    );
    assert.deepEqual(result.warnings, ["Пропущено слотов: 2"]);
    assert.equal(called("tx.training.create").length, 1);
  });

  it("не трогает пропущенные и уже материализованные слоты", async () => {
    reset();
    await materialize("u1", 7);

    const touched = called("tx.planSlot.update").map(
      (args: any) => args.where.id,
    );
    assert.deepEqual(touched, [11]);
    assert.equal(called("tx.training.create").length, 1);
  });

  it("повторный вызов не создаёт вторую тренировку по тому же слоту", async () => {
    reset();
    await materialize("u1", 7);
    const second = await materialize("u1", 7);

    assert.deepEqual(second.created, []);
    assert.equal(called("tx.training.create").length, 1);
    assert.equal(called("tx.planSlot.update").length, 1);
  });

  it("слот в прошлом не материализуется", async () => {
    reset();
    const result = await materialize("u1", 7, {
      from: at(-5, 0),
      to: at(30, 0),
    });

    assert.deepEqual(
      result.skipped.map((item: any) => [item.slotId, item.reason]),
      [
        [12, "у слота нет шаблона с упражнениями"],
        [13, "у слота нет шаблона с упражнениями"],
        [16, "дата слота уже прошла"],
      ],
    );
    assert.equal(
      called("tx.planSlot.update").some((args: any) => args.where.id === 16),
      false,
    );
  });

  it("окно материализации ограничивает слоты по дате", async () => {
    reset();
    const result = await materialize("u1", 7, {
      from: at(2, 0),
      to: at(2, 23),
    });

    assert.deepEqual(
      result.created.map((item: any) => item.slotId),
      [11],
    );
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.warnings, []);
  });
});
