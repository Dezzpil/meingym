import { assert } from "chai";
import { describe, it } from "node:test";
import {
  buildSchedule,
  computeEndDate,
  extendEndDate,
  isoWeekday,
  parsePreferredTime,
  planSlotMove,
  resolveWeekdays,
  startOfUtcDay,
  type PlanScheduleParams,
  type ShiftableSlot,
} from "@/core/planSchedule";

const DAY_MS = 86_400_000;
/** Понедельник, 09:30 UTC. */
const START = new Date("2026-01-05T09:30:00Z");

function params(overrides: Partial<PlanScheduleParams> = {}): PlanScheduleParams {
  return {
    startDate: START,
    durationWeeks: 4,
    trainingsPerWeek: 3,
    preferredDays: [],
    preferredTime: null,
    ...overrides,
  };
}

/** Смещение слота в сутках от дня старта (по началу суток в UTC). */
function dayOffset(date: Date, from: Date = START): number {
  return (
    (startOfUtcDay(date).getTime() - startOfUtcDay(from).getTime()) / DAY_MS
  );
}

function offsets(
  slots: { plannedTo: Date }[],
  from: Date = START,
): number[] {
  return slots.map((slot) => dayOffset(slot.plannedTo, from));
}

describe("buildSchedule: регулярность", () => {
  it("2 тренировки в неделю — равномерно через 3 дня", () => {
    const slots = buildSchedule(
      params({ trainingsPerWeek: 2, durationWeeks: 4 }),
      [1],
    );

    assert.equal(slots.length, 8);
    assert.deepEqual(offsets(slots), [0, 3, 7, 10, 14, 17, 21, 24]);
  });

  it("3 тренировки в неделю — через день", () => {
    const slots = buildSchedule(
      params({ trainingsPerWeek: 3, durationWeeks: 4 }),
      [1],
    );

    assert.equal(slots.length, 12);
    assert.deepEqual(offsets(slots), [0, 2, 4, 7, 9, 11, 14, 16, 18, 21, 23, 25]);
  });

  it("4 тренировки в неделю — два дня подряд, день отдыха, два дня подряд", () => {
    const slots = buildSchedule(
      params({ trainingsPerWeek: 4, durationWeeks: 4 }),
      [1],
    );

    assert.equal(slots.length, 16);
    assert.deepEqual(
      offsets(slots),
      [0, 1, 3, 5, 7, 8, 10, 12, 14, 15, 17, 19, 21, 22, 24, 26],
    );
  });

  it("длительность плана задаёт число недель, а не число слотов", () => {
    for (const durationWeeks of [2, 4, 6, 8]) {
      const slots = buildSchedule(
        params({ durationWeeks, trainingsPerWeek: 3 }),
        [1],
      );
      assert.equal(slots.length, durationWeeks * 3);
    }
  });
});

describe("buildSchedule: preferredDays", () => {
  it("дни недели заданы явно — слоты идут по ним", () => {
    const slots = buildSchedule(
      params({ trainingsPerWeek: 3, preferredDays: [1, 3, 5] }),
      [1],
    );

    assert.deepEqual(offsets(slots).slice(0, 3), [0, 2, 4]);
  });

  it("дней меньше, чем тренировок — недостающие берутся равномерно из остальных", () => {
    const resolved = resolveWeekdays(
      params({ trainingsPerWeek: 3, preferredDays: [1] }),
    );
    assert.deepEqual(resolved, [1, 2, 7]);

    const slots = buildSchedule(
      params({ trainingsPerWeek: 3, preferredDays: [1], durationWeeks: 2 }),
      [1],
    );
    assert.equal(slots.length, 6);
    assert.deepEqual(offsets(slots), [0, 1, 6, 7, 8, 13]);
  });

  it("дней больше, чем тренировок — берутся крайние из списка", () => {
    const resolved = resolveWeekdays(
      params({ trainingsPerWeek: 2, preferredDays: [1, 2, 3, 4, 5, 6, 7] }),
    );
    assert.deepEqual(resolved, [1, 7]);
  });

  it("некорректные и повторяющиеся дни отбрасываются", () => {
    const resolved = resolveWeekdays(
      params({ trainingsPerWeek: 2, preferredDays: [0, 8, 3, 3, -1] }),
    );
    assert.deepEqual(resolved, [1, 3]);
  });

  it("предпочтения не зависят от дня старта: слоты идут по дням недели", () => {
    // старт в среду: понедельник и пятница дают смещения 5 и 2
    const slots = buildSchedule(
      params({
        startDate: new Date("2026-01-07T09:30:00Z"),
        trainingsPerWeek: 2,
        preferredDays: [1, 5],
        durationWeeks: 1,
      }),
      [1],
    );

    assert.deepEqual(offsets(slots, new Date("2026-01-07T09:30:00Z")), [2, 5]);
  });

  it("preferredTime задаёт время слота, null — время старта плана", () => {
    const withTime = buildSchedule(
      params({ preferredTime: "18:45", durationWeeks: 1 }),
      [1],
    );
    assert.equal(withTime[0].plannedTo.toISOString(), "2026-01-05T18:45:00.000Z");

    const withoutTime = buildSchedule(params({ durationWeeks: 1 }), [1]);
    assert.equal(
      withoutTime[0].plannedTo.toISOString(),
      "2026-01-05T09:30:00.000Z",
    );
  });

  it("некорректное время игнорируется — берётся время старта", () => {
    const slots = buildSchedule(
      params({ preferredTime: "25:00", durationWeeks: 1 }),
      [1],
    );
    assert.equal(slots[0].plannedTo.toISOString(), "2026-01-05T09:30:00.000Z");
  });
});

describe("buildSchedule: границы недель", () => {
  it("каждый слот лежит внутри своей недели плана", () => {
    for (const trainingsPerWeek of [2, 3, 4]) {
      const slots = buildSchedule(params({ trainingsPerWeek }), [1]);

      slots.forEach((slot, index) => {
        const week = Math.floor(index / trainingsPerWeek);
        const inWeek = dayOffset(slot.plannedTo) - week * 7;
        assert.isTrue(
          inWeek >= 0 && inWeek <= 6,
          `слот #${index} вышел за пределы недели ${week}: смещение ${inWeek}`,
        );
      });
    }
  });

  it("недели не наезжают друг на друга: первый слот следующей недели позже последнего предыдущей", () => {
    const slots = buildSchedule(params({ trainingsPerWeek: 3 }), [1]);

    for (let week = 1; week < 4; week++) {
      const previous = slots[week * 3 - 1].plannedTo;
      const current = slots[week * 3].plannedTo;
      assert.isTrue(current.getTime() > previous.getTime());
    }
  });

  it("ни один слот не выходит за конец плана", () => {
    const end = computeEndDate(START, 4);

    for (const trainingsPerWeek of [2, 3, 4]) {
      const slots = buildSchedule(params({ trainingsPerWeek }), [1]);
      for (const slot of slots) {
        assert.isTrue(
          slot.plannedTo.getTime() < end.getTime(),
          `слот ${slot.plannedTo.toISOString()} за концом плана`,
        );
      }
    }
  });

  it("конец плана — начало суток через durationWeeks недель", () => {
    assert.equal(
      computeEndDate(START, 4).toISOString(),
      "2026-02-02T00:00:00.000Z",
    );
  });
});

describe("buildSchedule: чередование шаблонов", () => {
  it("шаблоны чередуются по кругу в порядке templateIds", () => {
    const slots = buildSchedule(
      params({ trainingsPerWeek: 3, durationWeeks: 2 }),
      [10, 20],
    );

    assert.deepEqual(
      slots.map((slot) => slot.templateId),
      [10, 20, 10, 20, 10, 20],
    );
  });

  it("цикл не сбивается на границе недели", () => {
    const slots = buildSchedule(
      params({ trainingsPerWeek: 3, durationWeeks: 2 }),
      [1, 2, 3],
    );

    assert.deepEqual(
      slots.map((slot) => slot.templateId),
      [1, 2, 3, 1, 2, 3],
    );
  });

  it("без шаблонов слоты создаются без привязки", () => {
    const slots = buildSchedule(params({ durationWeeks: 1 }), []);

    assert.equal(slots.length, 3);
    assert.deepEqual(
      slots.map((slot) => slot.templateId),
      [null, null, null],
    );
  });
});

describe("planSlotMove", () => {
  const slots: ShiftableSlot[] = [
    { id: 1, plannedTo: new Date("2026-01-05T10:00:00Z"), status: "PLANNED" },
    { id: 2, plannedTo: new Date("2026-01-07T10:00:00Z"), status: "PLANNED" },
    {
      id: 3,
      plannedTo: new Date("2026-01-09T10:00:00Z"),
      status: "MATERIALIZED",
    },
    { id: 4, plannedTo: new Date("2026-01-12T10:00:00Z"), status: "SKIPPED" },
    { id: 5, plannedTo: new Date("2026-01-14T10:00:00Z"), status: "PLANNED" },
  ];

  it("перенос сдвигает хвост из PLANNED-слотов на ту же дельту", () => {
    const { moves, deltaDays } = planSlotMove(
      slots,
      2,
      new Date("2026-01-08T10:00:00Z"),
      true,
    );

    assert.equal(deltaDays, 1);
    assert.deepEqual(
      moves.map((move) => move.id),
      [2, 5],
    );
    assert.equal(moves[0].plannedTo.toISOString(), "2026-01-08T10:00:00.000Z");
    assert.equal(moves[0].movedFrom?.toISOString(), "2026-01-07T10:00:00.000Z");
    assert.equal(moves[1].plannedTo.toISOString(), "2026-01-15T10:00:00.000Z");
    assert.equal(moves[1].movedFrom?.toISOString(), "2026-01-14T10:00:00.000Z");
  });

  it("материализованные и пропущенные слоты не двигаются", () => {
    const { moves } = planSlotMove(
      slots,
      2,
      new Date("2026-01-08T10:00:00Z"),
      true,
    );

    const movedIds = moves.map((move) => move.id);
    assert.notInclude(movedIds, 3);
    assert.notInclude(movedIds, 4);
  });

  it("предыдущие слоты не двигаются даже при сдвиге хвоста", () => {
    const { moves } = planSlotMove(
      slots,
      5,
      new Date("2026-01-16T10:00:00Z"),
      true,
    );

    assert.deepEqual(
      moves.map((move) => move.id),
      [5],
    );
  });

  it("без shiftTail переносится только сам слот", () => {
    const { moves, deltaDays } = planSlotMove(
      slots,
      2,
      new Date("2026-01-08T10:00:00Z"),
      false,
    );

    assert.equal(deltaDays, 1);
    assert.deepEqual(
      moves.map((move) => move.id),
      [2],
    );
  });

  it("перенос назад двигает хвост назад", () => {
    const { moves, deltaDays } = planSlotMove(
      slots,
      5,
      new Date("2026-01-13T10:00:00Z"),
      true,
    );

    assert.equal(deltaDays, -1);
    assert.equal(moves[0].plannedTo.toISOString(), "2026-01-13T10:00:00.000Z");
  });

  it("перенос на ту же дату не трогает хвост", () => {
    const { moves, deltaDays } = planSlotMove(
      slots,
      2,
      new Date("2026-01-07T10:00:00Z"),
      true,
    );

    assert.equal(deltaDays, 0);
    assert.equal(moves.length, 1);
    assert.equal(moves[0].movedFrom?.toISOString(), "2026-01-07T10:00:00.000Z");
  });

  it("несуществующий слот — пустой результат без сдвига", () => {
    const result = planSlotMove(slots, 99, new Date("2026-01-08T10:00:00Z"), true);

    assert.deepEqual(result.moves, []);
    assert.equal(result.deltaDays, 0);
  });

  it("дельта считается в целых сутках", () => {
    const { deltaDays } = planSlotMove(
      slots,
      2,
      new Date("2026-01-08T22:00:00Z"),
      true,
    );

    assert.equal(deltaDays, 2);
  });
});

describe("extendEndDate", () => {
  const endDate = new Date("2026-02-02T00:00:00Z");

  it("хвост внутри плана — конец не меняется", () => {
    const result = extendEndDate(endDate, new Date("2026-02-01T10:00:00Z"));

    assert.equal(result.endDate.toISOString(), endDate.toISOString());
    assert.equal(result.extendedDays, 0);
  });

  it("хвост в день конца — план продлевается на сутки", () => {
    const result = extendEndDate(endDate, new Date("2026-02-02T10:00:00Z"));

    assert.equal(result.endDate.toISOString(), "2026-02-03T00:00:00.000Z");
    assert.equal(result.extendedDays, 1);
  });

  it("хвост за концом — конец переезжает на сутки после последнего слота", () => {
    const result = extendEndDate(endDate, new Date("2026-02-05T10:00:00Z"));

    assert.equal(result.endDate.toISOString(), "2026-02-06T00:00:00.000Z");
    assert.equal(result.extendedDays, 4);
  });

  it("время слота не влияет на расчёт: конец всегда на начале суток", () => {
    const result = extendEndDate(endDate, new Date("2026-02-05T23:59:59Z"));

    assert.equal(result.endDate.getUTCHours(), 0);
    assert.equal(result.endDate.getUTCMinutes(), 0);
    assert.equal(result.extendedDays, 4);
  });
});

describe("вспомогательные функции расписания", () => {
  it("isoWeekday: воскресенье — 7", () => {
    assert.equal(isoWeekday(new Date("2026-01-04T12:00:00Z")), 7);
    assert.equal(isoWeekday(new Date("2026-01-05T12:00:00Z")), 1);
    assert.equal(isoWeekday(new Date("2026-01-10T12:00:00Z")), 6);
  });

  it("startOfUtcDay обнуляет время в UTC", () => {
    const start = startOfUtcDay(new Date("2026-01-05T23:59:59.999Z"));

    assert.equal(start.toISOString(), "2026-01-05T00:00:00.000Z");
  });

  it("parsePreferredTime принимает только HH:MM", () => {
    assert.deepEqual(parsePreferredTime("18:45"), { hours: 18, minutes: 45 });
    assert.deepEqual(parsePreferredTime("00:00"), { hours: 0, minutes: 0 });
    assert.isNull(parsePreferredTime("25:00"));
    assert.isNull(parsePreferredTime("18:60"));
    assert.isNull(parsePreferredTime("18.45"));
    assert.isNull(parsePreferredTime(null));
    assert.isNull(parsePreferredTime(undefined));
  });
});
