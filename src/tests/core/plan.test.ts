import assert from "node:assert/strict";
import { test } from "node:test";
import { prisma } from "@/tools/db";
import { computeEndDate } from "@/core/planSchedule";
import * as planService from "@/core/plan";

const userId = "u1";

type Call = { method: string; args: unknown[] };

const calls: Call[] = [];
const originals: { target: unknown; method: string; value: unknown }[] = [];

// Prisma отдаёт модели через прокси, поэтому методы подменяем присваиванием,
// как в tests/core/periods.test.ts.
function stub(
  model: string,
  method: string,
  impl: (...args: any[]) => unknown,
): void {
  const target = (prisma as any)[model];
  if (!originals.some((item) => item.target === target && item.method === method)) {
    originals.push({ target, method, value: target[method] });
  }
  target[method] = async (...args: any[]) => {
    calls.push({ method: `${model}.${method}`, args });
    return impl(...args);
  };
}

const called = (method: string) =>
  calls.filter((call) => call.method === method);

const arg = (method: string, index = 0): any => {
  const [call] = called(method);
  assert.ok(call, `метод не вызван: ${method}`);
  return call.args[index];
};

const currentPeriod = {
  id: 3,
  userId,
  startDate: new Date("2026-11-01T00:00:00.000Z"),
  endDate: null,
  isCurrent: true,
};

const slot = (
  id: number,
  plannedTo: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  planId: 7,
  templateId: 5,
  plannedTo: new Date(plannedTo),
  status,
  movedFrom: null,
  note: null,
  trainingId: null,
  Training: null,
  ...extra,
});

const planFixture = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  userId,
  periodId: 3,
  status: "DRAFT",
  goalText: "Жим 100 кг",
  durationWeeks: 8,
  startDate: new Date("2027-03-01T00:00:00.000Z"),
  endDate: new Date("2027-03-25T00:00:00.000Z"),
  trainingsPerWeek: 3,
  preferredDays: [1, 3, 5],
  preferredTime: "18:00",
  progressionOpts: null,
  Targets: [],
  Templates: [],
  Slots: [],
  OptsChanges: [],
  ...overrides,
});

const optsBase = (overrides: Record<string, unknown> = {}) => ({
  equipmentStep: 1,
  strengthPrepareSetsCount: 2,
  strengthWorkingSetsCount: 4,
  strengthWeightDelta: 2,
  strengthRepThreshold: 8,
  massSetsCount: 4,
  massWeightDelta: 2,
  massBigCountCoef: 1.8,
  massAddDropSet: true,
  lossCountMax: 15,
  lossCountStep: 1,
  lossWeightDelta: 1,
  lossMaxSets: 5,
  resetMultiplier: 0.9,
  durationSetsCount: 3,
  durationStepSec: 10,
  durationMaxSec: 120,
  durationParamStep: 1,
  durationMaxSets: 5,
  ...overrides,
});

function reset(): void {
  calls.length = 0;
  (prisma as any).$transaction = async (cb: any) => cb(prisma);
}

test("Сервис плана", async (context) => {
  context.after(() => {
    for (const item of originals) {
      (item.target as any)[item.method] = item.value;
    }
  });

  await context.test("createPlan отклоняет некорректную форму", async () => {
    reset();

    const base = {
      userId,
      goalText: "Жим 100 кг",
      durationWeeks: 8,
      trainingsPerWeek: 3,
    };

    await assert.rejects(
      () => planService.createPlan({ ...base, goalText: "   " }),
      /Цель плана не может быть пустой/,
    );
    await assert.rejects(
      () => planService.createPlan({ ...base, durationWeeks: 5 }),
      /Длительность плана — 2, 4, 6 или 8 недель/,
    );
    await assert.rejects(
      () => planService.createPlan({ ...base, trainingsPerWeek: 5 }),
      /Регулярность — 2, 3 или 4 тренировки в неделю/,
    );
    await assert.rejects(
      () => planService.createPlan({ ...base, preferredTime: "25:00" }),
      /Удобное время должно быть в формате HH:MM/,
    );
    assert.equal(calls.length, 0);
  });

  await context.test(
    "createPlan берёт текущий период и предупреждает об активном плане",
    async () => {
      reset();
      stub("trainingPeriod", "findFirst", () => currentPeriod);
      stub("trainingPlan", "findFirst", () => ({ id: 4 }));
      stub("trainingPlan", "create", (args: any) => ({
        ...planFixture(),
        ...args.data,
        Targets: [],
      }));

      const startDate = new Date("2027-03-01T00:00:00.000Z");
      const { plan, warnings } = await planService.createPlan({
        userId,
        goalText: "  Жим 100 кг  ",
        durationWeeks: 8,
        trainingsPerWeek: 3,
        startDate,
      });

      assert.deepEqual(warnings, [
        "В периоде уже есть активный план #4 — новый создан как черновик",
      ]);
      assert.equal(plan.goalText, "Жим 100 кг");
      assert.equal(arg("trainingPlan.create").data.periodId, 3);
      assert.equal(
        arg("trainingPlan.create").data.status,
        undefined,
        "статус должен остаться на значении по умолчанию",
      );
      assert.deepEqual(
        arg("trainingPlan.create").data.endDate,
        computeEndDate(startDate, 8),
      );
      assert.equal(
        called("trainingPeriod.create").length,
        0,
        "период без нужды не создаётся",
      );
    },
  );

  await context.test(
    "createPlan с newPeriod закрывает текущий период и начинает новый",
    async () => {
      reset();
      stub("trainingPeriod", "updateMany", () => ({ count: 1 }));
      stub("progressionStrategySimpleOpts", "findFirst", () => null);
      stub("trainingPeriod", "create", () => ({
        ...currentPeriod,
        id: 11,
      }));
      stub("trainingPlan", "findFirst", () => null);
      stub("trainingPlan", "create", (args: any) => ({
        ...planFixture(),
        ...args.data,
      }));

      const { plan, period, warnings } = await planService.createPlan({
        userId,
        goalText: "Жим 100 кг",
        durationWeeks: 4,
        trainingsPerWeek: 2,
        newPeriod: true,
      });

      assert.equal(period.id, 11);
      assert.equal(plan.periodId, 11);
      assert.deepEqual(warnings, [
        "Текущий период закрыт, под план начат новый период",
      ]);
      assert.equal(
        arg("trainingPeriod.updateMany").data.isCurrent,
        false,
        "прежний период должен быть закрыт",
      );
    },
  );

  await context.test("activatePlan не трогает уже активный план", async () => {
    reset();
    stub("trainingPlan", "findFirst", () => planFixture({ status: "ACTIVE" }));

    const { warnings } = await planService.activatePlan(userId, 7);

    assert.deepEqual(warnings, ["План уже активен"]);
    assert.equal(called("trainingPlan.update").length, 0);
  });

  await context.test("activatePlan отклоняет архивный план", async () => {
    reset();
    stub("trainingPlan", "findFirst", () =>
      planFixture({ status: "ARCHIVED" }),
    );

    await assert.rejects(
      () => planService.activatePlan(userId, 7),
      /Архивный план нельзя активировать/,
    );
  });

  await context.test("activatePlan отклоняет план закрытого периода", async () => {
    reset();
    stub("trainingPlan", "findFirst", () => planFixture());
    stub("trainingPeriod", "findFirst", () => ({ id: 3, isCurrent: false }));

    await assert.rejects(
      () => planService.activatePlan(userId, 7),
      /Период плана закрыт — активировать план нельзя/,
    );
  });

  await context.test(
    "activatePlan архивирует остальные активные планы и пишет аудит опций",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({ progressionOpts: { strengthWeightDelta: 2.5 } }),
      );
      stub("trainingPeriod", "findFirst", () => ({ id: 3, isCurrent: true }));
      stub("trainingPlan", "findMany", () => [{ id: 9 }, { id: 10 }]);
      stub("trainingPlan", "updateMany", () => ({ count: 2 }));
      stub("progressionStrategySimpleOpts", "findFirst", () => ({
        id: 1,
        ...optsBase(),
      }));
      stub("progressionStrategySimpleOpts", "update", () => ({}));
      stub("planProgressionOptsChange", "create", () => ({}));
      stub("trainingPlan", "update", () => planFixture({ status: "ACTIVE" }));

      const { warnings } = await planService.activatePlan(userId, 7);

      assert.deepEqual(warnings, [
        "В архив ушли ранее активные планы: #9, #10",
        "План изменил опции прогрессии периода: strengthWeightDelta",
      ]);

      const archiveOthers = arg("trainingPlan.updateMany");
      assert.deepEqual(archiveOthers.where, {
        userId,
        periodId: 3,
        status: "ACTIVE",
        id: { not: 7 },
      });
      assert.equal(archiveOthers.data.status, "ARCHIVED");

      assert.equal(
        arg("progressionStrategySimpleOpts.update").data.strengthWeightDelta,
        2.5,
      );

      const audit = arg("planProgressionOptsChange.create").data;
      assert.equal(audit.planId, 7);
      assert.equal(audit.periodId, 3);
      assert.equal(audit.before.strengthWeightDelta, 2);
      assert.equal(audit.after.strengthWeightDelta, 2.5);

      assert.deepEqual(arg("trainingPlan.update"), {
        where: { id: 7 },
        data: { status: "ACTIVE" },
      });
    },
  );

  await context.test(
    "activatePlan не пишет аудит, если опции плана совпадают с периодом",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({ progressionOpts: { strengthWeightDelta: 2 } }),
      );
      stub("trainingPeriod", "findFirst", () => ({ id: 3, isCurrent: true }));
      stub("trainingPlan", "findMany", () => []);
      stub("trainingPlan", "updateMany", () => ({ count: 0 }));
      stub("progressionStrategySimpleOpts", "findFirst", () => ({
        id: 1,
        ...optsBase(),
      }));
      stub("progressionStrategySimpleOpts", "update", () => {
        throw new Error("опции периода не должны меняться");
      });
      stub("planProgressionOptsChange", "create", () => {
        throw new Error("аудит не должен писаться");
      });
      stub("trainingPlan", "update", () => planFixture({ status: "ACTIVE" }));

      const { warnings } = await planService.activatePlan(userId, 7);

      assert.deepEqual(warnings, []);
      assert.equal(called("progressionStrategySimpleOpts.update").length, 0);
      assert.equal(called("planProgressionOptsChange.create").length, 0);
    },
  );

  await context.test(
    "updatePlanSlot не даёт пропустить материализованный слот",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({
          Slots: [slot(11, "2027-03-20T18:00:00.000Z", "MATERIALIZED")],
        }),
      );

      await assert.rejects(
        () =>
          planService.updatePlanSlot(userId, 7, 11, { status: "SKIPPED" }),
        /Слот уже материализован/,
      );
      assert.equal(called("planSlot.update").length, 0);
    },
  );

  await context.test("updatePlanSlot не переносит слот в прошлое", async () => {
    reset();
    stub("trainingPlan", "findFirst", () =>
      planFixture({
        Slots: [slot(11, "2027-03-20T18:00:00.000Z", "PLANNED")],
      }),
    );

    await assert.rejects(
      () =>
        planService.updatePlanSlot(userId, 7, 11, {
          plannedTo: new Date("2020-01-01T18:00:00.000Z"),
        }),
      /Слот нельзя перенести в прошлое/,
    );
    assert.equal(called("planSlot.update").length, 0);
  });

  await context.test(
    "updatePlanSlot не переносит слот с начатой тренировкой",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({
          Slots: [
            slot(11, "2027-03-20T18:00:00.000Z", "MATERIALIZED", {
              trainingId: 42,
              Training: {
                id: 42,
                startedAt: new Date("2027-03-20T18:05:00.000Z"),
                completedAt: null,
                plannedTo: new Date("2027-03-20T18:00:00.000Z"),
              },
            }),
          ],
        }),
      );

      await assert.rejects(
        () =>
          planService.updatePlanSlot(userId, 7, 11, {
            plannedTo: new Date("2027-03-22T18:00:00.000Z"),
          }),
        /Тренировка уже начата — перенос невозможен/,
      );
    },
  );

  await context.test(
    "updatePlanSlot сдвигает хвост расписания и не трогает пропущенные слоты",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({
          Slots: [
            slot(11, "2027-03-20T18:00:00.000Z", "PLANNED"),
            slot(12, "2027-03-22T18:00:00.000Z", "PLANNED"),
            slot(13, "2027-03-23T18:00:00.000Z", "SKIPPED"),
          ],
        }),
      );
      stub("planSlot", "update", () => ({}));

      const { warnings } = await planService.updatePlanSlot(userId, 7, 11, {
        plannedTo: new Date("2027-03-22T18:00:00.000Z"),
        shiftTail: true,
      });

      assert.deepEqual(warnings, [
        "Сдвинуто слотов вместе с перенесённым: 1",
      ]);

      const moves = called("planSlot.update").map((call) => call.args[0]);
      assert.deepEqual(moves, [
        {
          where: { id: 11 },
          data: {
            plannedTo: new Date("2027-03-22T18:00:00.000Z"),
            movedFrom: new Date("2027-03-20T18:00:00.000Z"),
          },
        },
        {
          where: { id: 12 },
          data: {
            plannedTo: new Date("2027-03-24T18:00:00.000Z"),
            movedFrom: new Date("2027-03-22T18:00:00.000Z"),
          },
        },
      ]);
      assert.equal(
        called("trainingPlan.update").length,
        0,
        "план не продлевается, пока хвост внутри срока",
      );
    },
  );

  await context.test(
    "updatePlanSlot продлевает план, когда хвост уехал за конец",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({
          Slots: [
            slot(11, "2027-03-20T18:00:00.000Z", "PLANNED"),
            slot(12, "2027-03-22T18:00:00.000Z", "PLANNED"),
          ],
        }),
      );
      stub("planSlot", "update", () => ({}));
      stub("trainingPlan", "update", () => planFixture());

      const { warnings } = await planService.updatePlanSlot(userId, 7, 11, {
        plannedTo: new Date("2027-03-26T18:00:00.000Z"),
        shiftTail: true,
      });

      assert.deepEqual(warnings, [
        "План продлён на 4 дн. — хвост расписания уехал за прежний конец",
        "Сдвинуто слотов вместе с перенесённым: 1",
      ]);
      assert.deepEqual(arg("trainingPlan.update"), {
        where: { id: 7 },
        data: { endDate: new Date("2027-03-29T00:00:00.000Z") },
      });
    },
  );

  await context.test(
    "updatePlanSlot возвращает пропущенный слот в расписание",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({
          Slots: [slot(12, "2027-03-22T18:00:00.000Z", "SKIPPED")],
        }),
      );
      stub("planSlot", "update", () => ({}));

      const { warnings } = await planService.updatePlanSlot(userId, 7, 12, {
        status: "PLANNED",
      });

      assert.deepEqual(warnings, []);
      assert.deepEqual(arg("planSlot.update"), {
        where: { id: 12 },
        data: { status: "PLANNED" },
      });
    },
  );

  await context.test(
    "updatePlanSlot сообщает об отсутствующем слоте",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () => planFixture({ Slots: [] }));

      await assert.rejects(
        () => planService.updatePlanSlot(userId, 7, 99, { status: "SKIPPED" }),
        /Слот не найден/,
      );
    },
  );

  await context.test(
    "materializePlanSlots работает только с активным планом",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () => planFixture());

      await assert.rejects(
        () => planService.materializePlanSlots(userId, 7),
        /Материализовать слоты можно только у активного плана/,
      );
    },
  );

  await context.test(
    "materializePlanSlots отклоняет план закрытого периода",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({ status: "ACTIVE" }),
      );
      stub("trainingPeriod", "findFirst", () => ({ id: 3, isCurrent: false }));

      await assert.rejects(
        () => planService.materializePlanSlots(userId, 7),
        /Период плана закрыт — материализация невозможна/,
      );
    },
  );

  await context.test(
    "materializePlanSlots требует набор оборудования по умолчанию",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({ status: "ACTIVE" }),
      );
      stub("trainingPeriod", "findFirst", () => ({ id: 3, isCurrent: true }));
      stub("equipment", "findFirst", () => null);

      await assert.rejects(
        () => planService.materializePlanSlots(userId, 7),
        /У пользователя нет набора оборудования по умолчанию/,
      );
    },
  );

  // Счастливый путь материализации не проверяем: он создаёт упражнения через
  // прогрессию и пересчитывает тренировку — это отдельные модули со своими тестами.
  await context.test(
    "materializePlanSlots пропускает слоты без шаблона и вне окна плана",
    async () => {
      reset();
      stub("trainingPlan", "findFirst", () =>
        planFixture({
          status: "ACTIVE",
          Slots: [
            slot(12, "2027-03-22T18:00:00.000Z", "PLANNED", { templateId: 99 }),
            slot(13, "2027-04-10T18:00:00.000Z", "PLANNED", { templateId: 5 }),
            slot(14, "2027-03-21T18:00:00.000Z", "SKIPPED", { templateId: 5 }),
          ],
          Templates: [{ id: 5, name: "Силовая А", Exercises: [{ actionId: 1 }] }],
        }),
      );
      stub("trainingPeriod", "findFirst", () => ({ id: 3, isCurrent: true }));
      stub("equipment", "findFirst", () => ({ id: 2, name: "Зал" }));
      stub("training", "create", () => {
        throw new Error("тренировка не должна создаваться");
      });

      const result = await planService.materializePlanSlots(userId, 7);

      assert.deepEqual(result.created, []);
      assert.deepEqual(
        result.skipped.map((item) => item.slotId),
        [12],
        "слот вне окна плана и пропущенный слот в выборку не попадают",
      );
      assert.equal(result.skipped[0]?.reason, "у слота нет шаблона с упражнениями");
      assert.deepEqual(result.warnings, ["Пропущено слотов: 1"]);
      assert.equal(called("training.create").length, 0);
    },
  );
});
