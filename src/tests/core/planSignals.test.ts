import { assert } from "chai";
import { describe, it } from "node:test";
import {
  ADHERENCE_CRITICAL_THRESHOLD,
  ADHERENCE_WARN_THRESHOLD,
  PLAN_ENDING_DAYS,
  buildPlanSignals,
  type PlanSignal,
  type PlanSignalsInput,
} from "@/core/planSignals";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-10-15T12:00:00Z");
/** До конца плана далеко — сигнал окончания по умолчанию не нужен. */
const FAR_END = new Date("2026-12-31T00:00:00Z");

function input(overrides: Partial<PlanSignalsInput> = {}): PlanSignalsInput {
  return {
    now: NOW,
    endDate: FAR_END,
    adherenceRate: null,
    completedSlots: 0,
    missedSlots: 0,
    explicitlySkippedSlots: 0,
    movedSlots: 0,
    targetsBehind: [],
    plateauVerdict: null,
    recoveryConflicts: 0,
    burnoutRisk: false,
    underloadedGroups: [],
    ...overrides,
  };
}

function codes(signals: PlanSignal[]): string[] {
  return signals.map((signal) => signal.code);
}

function byCode(signals: PlanSignal[], code: PlanSignal["code"]): PlanSignal {
  const found = signals.find((signal) => signal.code === code);
  assert.isDefined(found, `сигнал ${code} не найден`);
  return found as PlanSignal;
}

describe("buildPlanSignals: приверженность", () => {
  it("нет исходов — сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ adherenceRate: null })), []);
  });

  it("ниже критического порога — critical", () => {
    const signals = buildPlanSignals(input({ adherenceRate: 0.4 }));

    assert.deepEqual(codes(signals), ["adherence_low"]);
    assert.equal(byCode(signals, "adherence_low").severity, "critical");
    assert.equal(byCode(signals, "adherence_low").details?.adherenceRate, 0.4);
  });

  it("ровно на критическом пороге — уже не critical", () => {
    const signals = buildPlanSignals(
      input({ adherenceRate: ADHERENCE_CRITICAL_THRESHOLD }),
    );

    assert.equal(byCode(signals, "adherence_low").severity, "warn");
  });

  it("между порогами — warn", () => {
    const signals = buildPlanSignals(input({ adherenceRate: 0.6 }));

    assert.equal(byCode(signals, "adherence_low").severity, "warn");
  });

  it("ровно на предупреждающем пороге — сигнала нет", () => {
    assert.deepEqual(
      buildPlanSignals(input({ adherenceRate: ADHERENCE_WARN_THRESHOLD })),
      [],
    );
  });

  it("выше порога — сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ adherenceRate: 1 })), []);
  });

  it("сообщение показывает долю в процентах", () => {
    const signals = buildPlanSignals(input({ adherenceRate: 0.667 }));

    assert.include(byCode(signals, "adherence_low").message, "67%");
  });
});

describe("buildPlanSignals: пропуски и переносы", () => {
  it("неявные пропуски без явных — info", () => {
    const signals = buildPlanSignals(input({ missedSlots: 1 }));

    assert.deepEqual(codes(signals), ["slots_missed"]);
    const signal = byCode(signals, "slots_missed");
    assert.equal(signal.severity, "info");
    assert.equal(signal.details?.missedSlots, 1);
    assert.equal(signal.details?.explicitlySkippedSlots, 0);
  });

  it("явный пропуск тоже считается пропуском", () => {
    const signals = buildPlanSignals(input({ explicitlySkippedSlots: 2 }));

    assert.equal(byCode(signals, "slots_missed").severity, "info");
    assert.include(byCode(signals, "slots_missed").message, "2");
  });

  it("три пропуска и больше — warn", () => {
    const signals = buildPlanSignals(
      input({ missedSlots: 2, explicitlySkippedSlots: 1 }),
    );

    assert.equal(byCode(signals, "slots_missed").severity, "warn");
    assert.equal(byCode(signals, "slots_missed").details?.missedSlots, 2);
    assert.equal(
      byCode(signals, "slots_missed").details?.explicitlySkippedSlots,
      1,
    );
  });

  it("без пропусков сигнала нет", () => {
    assert.deepEqual(
      buildPlanSignals(input({ missedSlots: 0, explicitlySkippedSlots: 0 })),
      [],
    );
  });

  it("переносы — info с числом перенесённых слотов", () => {
    const signals = buildPlanSignals(input({ movedSlots: 2 }));

    assert.deepEqual(codes(signals), ["slots_moved"]);
    assert.equal(byCode(signals, "slots_moved").severity, "info");
    assert.equal(byCode(signals, "slots_moved").details?.movedSlots, 2);
  });

  it("без переносов сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ movedSlots: 0 })), []);
  });
});

describe("buildPlanSignals: цели", () => {
  it("отстающие цели — warn с их названиями", () => {
    const signals = buildPlanSignals(
      input({ targetsBehind: ["Жим лёжа — вес", "Вес тела"] }),
    );

    const signal = byCode(signals, "targets_behind");
    assert.equal(signal.severity, "warn");
    assert.include(signal.message, "Жим лёжа — вес");
    assert.include(signal.message, "Вес тела");
    assert.deepEqual(signal.details?.targets, ["Жим лёжа — вес", "Вес тела"]);
  });

  it("нет отстающих — сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ targetsBehind: [] })), []);
  });
});

describe("buildPlanSignals: плато и регресс", () => {
  it("плато — warn", () => {
    const signals = buildPlanSignals(input({ plateauVerdict: "plateau" }));

    const signal = byCode(signals, "plateau");
    assert.equal(signal.severity, "warn");
    assert.equal(signal.details?.verdict, "plateau");
  });

  it("регресс — critical", () => {
    const signals = buildPlanSignals(input({ plateauVerdict: "regression" }));

    assert.equal(byCode(signals, "plateau").severity, "critical");
    assert.equal(
      byCode(signals, "plateau").details?.verdict,
      "regression",
    );
  });

  it("рост и нехватка данных — сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ plateauVerdict: "growth" })), []);
    assert.deepEqual(
      buildPlanSignals(input({ plateauVerdict: "insufficient_data" })),
      [],
    );
    assert.deepEqual(buildPlanSignals(input({ plateauVerdict: null })), []);
  });
});

describe("buildPlanSignals: восстановление, выгорание, недогруз", () => {
  it("конфликты восстановления — warn с числом конфликтов", () => {
    const signals = buildPlanSignals(input({ recoveryConflicts: 3 }));

    const signal = byCode(signals, "recovery_conflicts");
    assert.equal(signal.severity, "warn");
    assert.equal(signal.details?.conflicts, 3);
  });

  it("без конфликтов сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ recoveryConflicts: 0 })), []);
  });

  it("риск выгорания — critical", () => {
    const signals = buildPlanSignals(input({ burnoutRisk: true }));

    assert.deepEqual(codes(signals), ["burnout_risk"]);
    assert.equal(byCode(signals, "burnout_risk").severity, "critical");
  });

  it("без риска выгорания сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ burnoutRisk: false })), []);
  });

  it("недогруженные группы — info со списком", () => {
    const signals = buildPlanSignals(
      input({ underloadedGroups: ["Грудь", "Спина"] }),
    );

    const signal = byCode(signals, "underloaded_groups");
    assert.equal(signal.severity, "info");
    assert.include(signal.message, "Грудь");
    assert.deepEqual(signal.details?.groups, ["Грудь", "Спина"]);
  });

  it("без недогруженных групп сигнала нет", () => {
    assert.deepEqual(buildPlanSignals(input({ underloadedGroups: [] })), []);
  });
});

describe("buildPlanSignals: окончание плана", () => {
  it("до конца ровно неделя — сигнал с числом дней", () => {
    const signals = buildPlanSignals(
      input({ endDate: new Date(NOW.getTime() + PLAN_ENDING_DAYS * DAY_MS) }),
    );

    const signal = byCode(signals, "plan_ending");
    assert.equal(signal.severity, "info");
    assert.equal(signal.details?.daysLeft, PLAN_ENDING_DAYS);
  });

  it("до конца меньше недели — сигнал есть", () => {
    const signals = buildPlanSignals(
      input({ endDate: new Date(NOW.getTime() + 1.5 * DAY_MS) }),
    );

    assert.equal(byCode(signals, "plan_ending").details?.daysLeft, 2);
  });

  it("последний день плана — сигнал есть", () => {
    const signals = buildPlanSignals(input({ endDate: NOW }));

    assert.equal(byCode(signals, "plan_ending").details?.daysLeft, 0);
  });

  it("до конца больше недели — сигнала нет", () => {
    const signals = buildPlanSignals(
      input({ endDate: new Date(NOW.getTime() + 8 * DAY_MS) }),
    );

    assert.deepEqual(codes(signals), []);
  });

  it("план уже закончился — сигнала нет", () => {
    const signals = buildPlanSignals(
      input({ endDate: new Date(NOW.getTime() - DAY_MS) }),
    );

    assert.deepEqual(codes(signals), []);
  });
});

describe("buildPlanSignals: порядок и совместимость сигналов", () => {
  it("несколько сигналов собираются вместе и не дублируются", () => {
    const signals = buildPlanSignals(
      input({
        adherenceRate: 0.4,
        completedSlots: 2,
        missedSlots: 2,
        explicitlySkippedSlots: 1,
        movedSlots: 1,
        targetsBehind: ["Вес тела"],
        plateauVerdict: "regression",
        recoveryConflicts: 1,
        burnoutRisk: true,
        underloadedGroups: ["Ноги"],
        endDate: new Date(NOW.getTime() + 3 * DAY_MS),
      }),
    );

    assert.deepEqual(codes(signals), [
      "adherence_low",
      "slots_missed",
      "slots_moved",
      "targets_behind",
      "plateau",
      "recovery_conflicts",
      "burnout_risk",
      "underloaded_groups",
      "plan_ending",
    ]);
    assert.equal(new Set(codes(signals)).size, signals.length);
  });

  it("выполненные слоты сами по себе сигнала не дают", () => {
    assert.deepEqual(
      buildPlanSignals(input({ completedSlots: 12, adherenceRate: 1 })),
      [],
    );
  });
});
