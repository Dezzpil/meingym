import { assert } from "chai";
import { describe, it } from "node:test";
import {
  evaluateTarget,
  expectedAtWeek,
  weekIndexAt,
  type PlanTargetShape,
} from "@/core/planProgress";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Понедельник, 08:00 UTC. */
const START = new Date("2026-01-05T08:00:00Z");

function target(overrides: Partial<PlanTargetShape> = {}): PlanTargetShape {
  return {
    kind: "EXERCISE_RESULT",
    baselineValue: 100,
    targetValue: 120,
    direction: "UP",
    ...overrides,
  };
}

function progress(
  shape: PlanTargetShape,
  input: { startDate?: Date; durationWeeks?: number; now: Date; fact: number | null },
) {
  return evaluateTarget(shape, {
    startDate: input.startDate ?? START,
    durationWeeks: input.durationWeeks ?? 4,
    now: input.now,
    fact: input.fact,
  });
}

describe("expectedAtWeek", () => {
  const shape = target({ baselineValue: 100, targetValue: 120 });

  it("нулевая неделя — baseline", () => {
    assert.closeTo(expectedAtWeek(shape, 0, 4), 100, 1e-9);
  });

  it("линейная интерполяция от baseline к target", () => {
    assert.closeTo(expectedAtWeek(shape, 1, 4), 105, 1e-9);
    assert.closeTo(expectedAtWeek(shape, 2, 4), 110, 1e-9);
    assert.closeTo(expectedAtWeek(shape, 3, 4), 115, 1e-9);
  });

  it("последняя неделя — target", () => {
    assert.closeTo(expectedAtWeek(shape, 4, 4), 120, 1e-9);
  });

  it("неделя за пределами плана зажимается", () => {
    assert.closeTo(expectedAtWeek(shape, 9, 4), 120, 1e-9);
    assert.closeTo(expectedAtWeek(shape, -3, 4), 100, 1e-9);
  });

  it("нулевая длительность — сразу target", () => {
    assert.closeTo(expectedAtWeek(shape, 1, 0), 120, 1e-9);
  });

  it("направление DOWN интерполируется вниз", () => {
    const down = target({
      baselineValue: 100,
      targetValue: 80,
      direction: "DOWN",
    });

    assert.closeTo(expectedAtWeek(down, 2, 4), 90, 1e-9);
    assert.closeTo(expectedAtWeek(down, 4, 4), 80, 1e-9);
  });

  it("baseline равен target — ожидание не меняется", () => {
    const flat = target({ baselineValue: 90, targetValue: 90 });

    assert.closeTo(expectedAtWeek(flat, 2, 4), 90, 1e-9);
  });
});

describe("weekIndexAt", () => {
  it("до старта плана — первая неделя", () => {
    assert.equal(
      weekIndexAt(START, new Date(START.getTime() - 3 * DAY_MS), 4),
      1,
    );
    assert.equal(weekIndexAt(START, new Date(START.getTime() - 1), 4), 1);
  });

  it("в момент старта и внутри первой недели — неделя 1", () => {
    assert.equal(weekIndexAt(START, START, 4), 1);
    assert.equal(
      weekIndexAt(START, new Date(START.getTime() + 6.9 * DAY_MS), 4),
      1,
    );
  });

  it("каждая полная неделя увеличивает индекс", () => {
    assert.equal(
      weekIndexAt(START, new Date(START.getTime() + 7 * DAY_MS), 4),
      2,
    );
    assert.equal(
      weekIndexAt(START, new Date(START.getTime() + 21 * DAY_MS), 4),
      4,
    );
  });

  it("после конца плана индекс зажимается длительностью", () => {
    assert.equal(
      weekIndexAt(START, new Date(START.getTime() + 100 * DAY_MS), 4),
      4,
    );
    assert.equal(
      weekIndexAt(START, new Date(START.getTime() + 4 * WEEK_MS + 1), 4),
      4,
    );
  });
});

describe("evaluateTarget: направление UP", () => {
  const shape = target({ baselineValue: 100, targetValue: 120 });
  // неделя 2 из 4: ожидание 110, размах 20, допуск 5% = 1
  const now = new Date(START.getTime() + 7 * DAY_MS);

  it("факт в пределах допуска 5% — по графику", () => {
    assert.equal(progress(shape, { now, fact: 110 }).status, "on_track");
    assert.equal(progress(shape, { now, fact: 110.9 }).status, "on_track");
    assert.equal(progress(shape, { now, fact: 109.1 }).status, "on_track");
  });

  it("факт выше ожидания больше допуска — впереди графика", () => {
    assert.equal(progress(shape, { now, fact: 111.1 }).status, "ahead");
    assert.equal(progress(shape, { now, fact: 118 }).status, "ahead");
  });

  it("факт ниже ожидания больше допуска — отстаём", () => {
    assert.equal(progress(shape, { now, fact: 108.9 }).status, "behind");
    assert.equal(progress(shape, { now, fact: 100 }).status, "behind");
  });

  it("граница допуска: ровно 5% размаха — ещё по графику", () => {
    assert.equal(progress(shape, { now, fact: 111 }).status, "on_track");
    assert.equal(progress(shape, { now, fact: 109 }).status, "on_track");
  });

  it("достижение target — achieved, даже если ниже ожидания", () => {
    const result = progress(shape, { now, fact: 120 });

    assert.equal(result.status, "achieved");
    assert.closeTo(result.progress as number, 1, 1e-9);
  });

  it("факта нет — no_data, ожидание и неделя всё равно считаются", () => {
    const result = progress(shape, { now, fact: null });

    assert.equal(result.status, "no_data");
    assert.isNull(result.fact);
    assert.isNull(result.progress);
    assert.closeTo(result.expected, 110, 1e-9);
    assert.equal(result.weekIndex, 2);
  });

  it("прогресс — доля пути от baseline к target", () => {
    assert.closeTo(progress(shape, { now, fact: 110 }).progress as number, 0.5, 1e-9);
    assert.closeTo(progress(shape, { now, fact: 105 }).progress as number, 0.25, 1e-9);
    assert.closeTo(progress(shape, { now, fact: 90 }).progress as number, -0.5, 1e-9);
  });

  it("на последней неделе ожидание равно target", () => {
    const lastWeek = new Date(START.getTime() + 3 * WEEK_MS);
    const result = progress(shape, { now: lastWeek, fact: 115 });

    assert.equal(result.weekIndex, 4);
    assert.closeTo(result.expected, 120, 1e-9);
    assert.equal(result.status, "behind");
  });
});

describe("evaluateTarget: направление DOWN", () => {
  const shape = target({
    kind: "BODY_WEIGHT",
    baselineValue: 100,
    targetValue: 80,
    direction: "DOWN",
  });
  // неделя 2 из 4: ожидание 90, размах 20, допуск 1
  const now = new Date(START.getTime() + 7 * DAY_MS);

  it("факт ниже ожидания — впереди графика", () => {
    assert.equal(progress(shape, { now, fact: 88 }).status, "ahead");
    assert.equal(progress(shape, { now, fact: 85 }).status, "ahead");
  });

  it("факт выше ожидания — отстаём", () => {
    assert.equal(progress(shape, { now, fact: 92 }).status, "behind");
    assert.equal(progress(shape, { now, fact: 100 }).status, "behind");
  });

  it("в пределах допуска — по графику", () => {
    assert.equal(progress(shape, { now, fact: 90 }).status, "on_track");
    assert.equal(progress(shape, { now, fact: 89.1 }).status, "on_track");
    assert.equal(progress(shape, { now, fact: 90.9 }).status, "on_track");
  });

  it("достижение target — achieved", () => {
    assert.equal(progress(shape, { now, fact: 80 }).status, "achieved");
    assert.equal(progress(shape, { now, fact: 75 }).status, "achieved");
  });

  it("прогресс считается вниз по знаку", () => {
    assert.closeTo(progress(shape, { now, fact: 90 }).progress as number, 0.5, 1e-9);
    assert.closeTo(progress(shape, { now, fact: 95 }).progress as number, 0.25, 1e-9);
  });
});

describe("evaluateTarget: baseline равен target", () => {
  const shape = target({
    kind: "ADHERENCE",
    baselineValue: 90,
    targetValue: 90,
  });
  const now = new Date(START.getTime() + 7 * DAY_MS);

  it("прогресс не определён — делить не на что", () => {
    const result = progress(shape, { now, fact: 85 });

    assert.isNull(result.progress);
    assert.closeTo(result.expected, 90, 1e-9);
  });

  it("отклонение вниз без размаха — по графику", () => {
    assert.equal(progress(shape, { now, fact: 85 }).status, "on_track");
    assert.equal(progress(shape, { now, fact: 89 }).status, "on_track");
  });

  it("факт не ниже target — achieved", () => {
    assert.equal(progress(shape, { now, fact: 90 }).status, "achieved");
    assert.equal(progress(shape, { now, fact: 95 }).status, "achieved");
  });
});

describe("evaluateTarget: границы плана", () => {
  const shape = target({ baselineValue: 100, targetValue: 120 });

  it("до старта плана — первая неделя и ожидание чуть выше baseline", () => {
    const result = progress(shape, {
      now: new Date(START.getTime() - 2 * DAY_MS),
      fact: 100,
    });

    assert.equal(result.weekIndex, 1);
    assert.closeTo(result.expected, 105, 1e-9);
    assert.equal(result.status, "behind");
  });

  it("после конца плана — последняя неделя и ожидание равно target", () => {
    const result = progress(shape, {
      now: new Date(START.getTime() + 30 * DAY_MS),
      fact: 118,
    });

    assert.equal(result.weekIndex, 4);
    assert.closeTo(result.expected, 120, 1e-9);
    assert.equal(result.status, "behind");
  });
});
