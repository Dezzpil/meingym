import { describe, it, before, beforeEach, after, mock } from "node:test";
import assert from "node:assert/strict";

type CoreName =
  | "materializePlanSlots"
  | "generatePlanSlots"
  | "updatePlanSlot"
  | "activatePlan"
  | "archivePlan";

const calls: { name: string; args: unknown[] }[] = [];
const slotQueries: unknown[] = [];
const revalidated: string[] = [];
const impls = new Map<CoreName, (...args: unknown[]) => Promise<unknown>>();
let slotRow: { plannedTo: Date } | null = {
  plannedTo: new Date("2026-12-20T18:30:00.000Z"),
};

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

const coreMock =
  (name: CoreName) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    const impl = impls.get(name);
    if (!impl) throw new Error(`нет реализации для ${name}`);
    return impl(...args);
  };

const coreArgs = (name: CoreName): unknown[] => {
  const call = calls.find((item) => item.name === name);
  assert.ok(call, `ядро не вызвано: ${name}`);
  return call.args;
};

describe("Серверные экшены плана", () => {
  let actions: typeof import("@/app/trainings/plan/actions");

  before(async () => {
    mock.method(console, "error", () => {});

    mockModule("@/tools/auth", { getCurrentUserId: async () => "u1" });
    mockModule("next/cache", {
      revalidatePath: (path: string) => revalidated.push(path),
    });
    mockModule("@/tools/db", {
      prisma: {
        planSlot: {
          findFirst: async (args: unknown) => {
            slotQueries.push(args);
            return slotRow;
          },
        },
      },
    });
    mockModule("@/core/plan", {
      materializePlanSlots: coreMock("materializePlanSlots"),
      generatePlanSlots: coreMock("generatePlanSlots"),
      updatePlanSlot: coreMock("updatePlanSlot"),
      activatePlan: coreMock("activatePlan"),
      archivePlan: coreMock("archivePlan"),
    });

    actions = await import("@/app/trainings/plan/actions");
  });

  beforeEach(() => {
    calls.length = 0;
    slotQueries.length = 0;
    revalidated.length = 0;
    impls.clear();
    slotRow = { plannedTo: new Date("2026-12-20T18:30:00.000Z") };
  });

  after(() => {
    mock.restoreAll();
  });

  it("материализует слоты активного плана и сообщает итог с предупреждениями", async () => {
    impls.set("materializePlanSlots", async () => ({
      created: [{ id: 1 }, { id: 2 }],
      warnings: ["План продлён на 1 день"],
    }));

    const result = await actions.materializePlanSlotsAction({ planId: 7 });

    assert.equal(result.ok, true);
    assert.deepEqual(result.messages, [
      "Создано тренировок: 2",
      "План продлён на 1 день",
    ]);
    assert.deepEqual(coreArgs("materializePlanSlots"), ["u1", 7]);
    assert.deepEqual(revalidated, ["/trainings/plan", "/trainings"]);
  });

  it("пересобирает расписание и считает созданные слоты", async () => {
    impls.set("generatePlanSlots", async () => ({ created: 12, warnings: [] }));

    const result = await actions.generatePlanSlotsAction({ planId: 7 });

    assert.equal(result.ok, true);
    assert.deepEqual(result.messages, ["Создано слотов: 12"]);
  });

  it("переносит слот, сохраняя время в UTC и сдвигая хвост по умолчанию", async () => {
    impls.set("updatePlanSlot", async () => ({ plan: null, warnings: [] }));

    const result = await actions.movePlanSlotAction({
      planId: 7,
      slotId: 11,
      plannedTo: "2026-12-23",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.messages, ["Слот перенесён на 2026-12-23"]);

    const patch = coreArgs("updatePlanSlot")[3] as {
      plannedTo: Date;
      shiftTail: boolean;
    };
    assert.equal(patch.plannedTo.toISOString(), "2026-12-23T18:30:00.000Z");
    assert.equal(patch.shiftTail, true);
  });

  it("не сдвигает хвост, если пользователь снял галочку", async () => {
    impls.set("updatePlanSlot", async () => ({ plan: null, warnings: [] }));

    await actions.movePlanSlotAction({
      planId: 7,
      slotId: 11,
      plannedTo: "2026-12-23",
      shiftTail: false,
    });

    const patch = coreArgs("updatePlanSlot")[3] as { shiftTail: boolean };
    assert.equal(patch.shiftTail, false);
  });

  it("отклоняет несуществующую дату и не трогает ядро", async () => {
    const result = await actions.movePlanSlotAction({
      planId: 7,
      slotId: 11,
      plannedTo: "2026-02-31",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error, "Такой даты не существует");
    assert.equal(calls.length, 0);
  });

  it("отклоняет дату не в формате ГГГГ-ММ-ДД", async () => {
    const result = await actions.movePlanSlotAction({
      planId: 7,
      slotId: 11,
      plannedTo: "23.12.2026",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error, "Укажите дату в формате ГГГГ-ММ-ДД");
    assert.equal(slotQueries.length, 0);
  });

  it("не находит слот чужого плана", async () => {
    slotRow = null;

    const result = await actions.movePlanSlotAction({
      planId: 7,
      slotId: 11,
      plannedTo: "2026-12-23",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error, "Слот не найден");
    assert.equal(calls.length, 0);
  });

  it("помечает слот пропущенным", async () => {
    impls.set("updatePlanSlot", async () => ({ plan: null, warnings: [] }));

    const result = await actions.skipPlanSlotAction({ planId: 7, slotId: 11 });

    assert.equal(result.ok, true);
    assert.deepEqual(result.messages, ["Слот отмечен пропущенным"]);
    assert.deepEqual(coreArgs("updatePlanSlot"), [
      "u1",
      7,
      11,
      { status: "SKIPPED" },
    ]);
  });

  it("возвращает пропущенный слот в расписание", async () => {
    impls.set("updatePlanSlot", async () => ({
      plan: null,
      warnings: ["Хвост расписания сдвинут"],
    }));

    const result = await actions.restorePlanSlotAction({
      planId: 7,
      slotId: 11,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.messages, [
      "Слот возвращён в расписание",
      "Хвост расписания сдвинут",
    ]);
    assert.deepEqual(coreArgs("updatePlanSlot"), [
      "u1",
      7,
      11,
      { status: "PLANNED" },
    ]);
  });

  it("активирует и архивирует план", async () => {
    impls.set("activatePlan", async () => ({ warnings: [] }));
    impls.set("archivePlan", async () => undefined);

    const activated = await actions.activatePlanAction({ planId: 7 });
    const archived = await actions.archivePlanAction({ planId: 7 });

    assert.deepEqual(activated.messages, ["План активирован"]);
    assert.deepEqual(archived.messages, ["План отправлен в архив"]);
  });

  it("отклоняет некорректный идентификатор плана до обращения к ядру", async () => {
    const result = await actions.materializePlanSlotsAction({ planId: 0 });

    assert.equal(result.ok, false);
    assert.equal(result.error, "Некорректный идентификатор плана");
    assert.equal(calls.length, 0);
    assert.deepEqual(revalidated, []);
  });

  it("показывает известный guard ядра как есть", async () => {
    impls.set("updatePlanSlot", async () => {
      throw new Error("Слот нельзя перенести в прошлое");
    });

    const result = await actions.skipPlanSlotAction({ planId: 7, slotId: 11 });

    assert.equal(result.ok, false);
    assert.equal(result.error, "Слот нельзя перенести в прошлое");
    assert.deepEqual(revalidated, []);
  });

  it("прячет неизвестную ошибку за общим текстом", async () => {
    impls.set("archivePlan", async () => {
      throw new Error("P2025: запись не найдена");
    });

    const result = await actions.archivePlanAction({ planId: 7 });

    assert.equal(result.ok, false);
    assert.equal(
      result.error,
      "Не удалось выполнить действие, попробуйте ещё раз",
    );
  });
});
