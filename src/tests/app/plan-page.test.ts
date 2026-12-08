import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// tsx собирает JSX в классическом режиме, а страница React не импортирует —
// как и в Next, где это делает компилятор.
(globalThis as unknown as { React: unknown }).React = React;

const planRow = {
  id: 7,
  periodId: 3,
  status: "ACTIVE",
  goalText: "Жим 100 кг",
  durationWeeks: 8,
  startDate: new Date("2026-12-01T00:00:00.000Z"),
  endDate: new Date("2027-01-26T00:00:00.000Z"),
  trainingsPerWeek: 3,
  preferredDays: [1, 3, 5],
  preferredTime: "18:00",
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  Period: {
    id: 3,
    startDate: new Date("2026-11-01T00:00:00.000Z"),
    endDate: null,
    isCurrent: true,
  },
  _count: { Slots: 3, Targets: 1, Templates: 2 },
};

const review = {
  plan: {
    id: 7,
    periodId: 3,
    goalText: "Жим 100 кг",
    status: "ACTIVE",
    durationWeeks: 8,
    startDate: new Date("2026-12-01T00:00:00.000Z"),
    endDate: new Date("2027-01-26T00:00:00.000Z"),
    trainingsPerWeek: 3,
    preferredDays: [1, 3, 5],
    preferredTime: "18:00",
  },
  targets: [
    {
      id: 1,
      kind: "EXERCISE_RESULT",
      label: "Жим лёжа — вес",
      unit: "кг",
      baselineValue: 80,
      targetValue: 100,
      direction: "UP",
      fact: 85,
      expected: 90,
      progress: 0.25,
      weekIndex: 2,
      status: "behind",
    },
  ],
  slots: [
    {
      id: 11,
      plannedTo: new Date("2026-12-20T18:00:00.000Z"),
      movedFrom: null,
      status: "PLANNED",
      state: "planned",
      templateId: 5,
      templateName: "Силовая А",
      trainingId: null,
      note: null,
    },
    {
      id: 12,
      plannedTo: new Date("2026-12-22T18:00:00.000Z"),
      movedFrom: null,
      status: "SKIPPED",
      state: "skipped",
      templateId: 6,
      templateName: "Силовая Б",
      trainingId: null,
      note: "командировка",
    },
    {
      id: 13,
      plannedTo: new Date("2026-12-24T18:00:00.000Z"),
      movedFrom: new Date("2026-12-23T18:00:00.000Z"),
      status: "MATERIALIZED",
      state: "active",
      templateId: 5,
      templateName: "Силовая А",
      trainingId: 42,
      note: null,
    },
  ],
  stats: {
    total: 3,
    completed: 0,
    active: 1,
    planned: 1,
    missed: 0,
    skipped: 1,
    moved: 1,
    adherenceRate: 0,
  },
  signals: [
    {
      code: "targets_behind",
      severity: "warn",
      message: "Отстаём от графика по целям: Жим лёжа — вес",
    },
  ],
  optsChanges: [
    {
      changedAt: new Date("2026-12-01T10:00:00.000Z"),
      before: { strengthWeightDelta: 2 },
      after: { strengthWeightDelta: 2.5 },
    },
  ],
};

describe("Страница плана тренировок", () => {
  let render: () => Promise<string>;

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
    mockModule("@/tools/auth", { getCurrentUserId: async () => "u1" });
    mockModule("@/core/plan", { listPlans: async () => [planRow] });
    mockModule("@/core/planReview", { computePlanReview: async () => review });

    const { default: Page } = await import("@/app/trainings/plan/page");
    render = async () => {
      const element = await (Page as (props: unknown) => Promise<unknown>)({
        searchParams: {},
      });
      return renderToStaticMarkup(element as never);
    };
  });

  after(() => {
    mock.restoreAll();
  });

  it("показывает цель, таргеты, расписание, сигналы и аудит опций", async () => {
    const html = await render();

    assert.ok(html.includes("Жим 100 кг"), "нет цели плана");
    assert.ok(html.includes("Жим лёжа — вес"), "нет таргета");
    assert.ok(html.includes("Отстаём от графика"), "нет сигнала");
    assert.ok(html.includes("Прибавка веса (сила)"), "нет аудита опций");
    assert.ok(html.includes("Перенесено"), "нет отметки переноса");
    assert.ok(html.includes("/trainings/42"), "нет ссылки на тренировку");
  });

  it("показывает время слота в UTC, а не в часовом поясе смотрящего", async () => {
    const html = await render();

    assert.ok(html.includes("18:00"), "время слота не 18:00");
    assert.ok(!html.includes("21:00"), "время уехало на часовой пояс");
    assert.ok(html.includes("UTC"), "нет подписи часового пояса");
  });

  it("даёт действия слоту по его статусу", async () => {
    const html = await render();

    assert.ok(html.includes("Пропустить"), "у запланированного слота нет пропуска");
    assert.ok(
      html.includes("Вернуть в расписание"),
      "у пропущенного слота нет возврата",
    );
  });
});
