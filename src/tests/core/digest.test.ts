import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PersonalRecordType, Purpose, SorenessIntensity } from "@prisma/client";
import {
  buildWeeklyDigestPayload,
  getPreviousWeekBorders,
  getWeekBorders,
  shiftWeeks,
  type DigestCheckup,
  type DigestInput,
  type DigestMuscleLoad,
  type DigestRecord,
  type DigestSoreness,
  type DigestTraining,
} from "@/core/digest";

const MONDAY = new Date(2026, 11, 7); // понедельник
const NOW = new Date(2026, 11, 11, 10, 0); // пятница той же недели

function makeTraining(
  over: Partial<DigestTraining> & { id: number },
): DigestTraining {
  return {
    plannedTo: MONDAY,
    startedAt: null,
    completedAt: null,
    difficultyScore: 0,
    executedDifficultyScore: 0,
    muscleSignature: null,
    exercises: [],
    ...over,
  };
}

function makeCheckup(over: Partial<DigestCheckup> = {}): DigestCheckup {
  return {
    sleep: 4,
    nutrition: 4,
    preWorkoutTaken: null,
    stressPresent: null,
    burnoutExhaustion: null,
    burnoutDistance: null,
    burnoutCognitive: null,
    burnoutEmotional: null,
    burnoutScore: null,
    ...over,
  };
}

function makeRecord(
  over: Partial<DigestRecord> & { id: number },
): DigestRecord {
  return {
    actionId: 1,
    purpose: Purpose.MASS,
    type: PersonalRecordType.MAX_WEIGHT,
    isAllTime: false,
    value: 100,
    reps: 5,
    trainingId: 1,
    achievedAt: new Date(2026, 11, 8, 12, 0),
    previousValue: null,
    actionTitle: "Жим лёжа",
    ...over,
  };
}

function makeLoad(
  over: Partial<DigestMuscleLoad> & { muscleGroupId: number },
): DigestMuscleLoad {
  return {
    title: `Группа ${over.muscleGroupId}`,
    plannedLoad: 0,
    executedLoad: 0,
    agonyCnt: 1,
    ...over,
  };
}

function emptyInput(over: Partial<DigestInput> = {}): DigestInput {
  return {
    weekStart: MONDAY,
    now: NOW,
    trainings: [],
    loads: [],
    checkups: [],
    records: [],
    soreness: [],
    ...over,
  };
}

describe("getWeekBorders", () => {
  it("понедельник 00:00 открывает неделю и сам в неё попадает", () => {
    const { weekStart, weekEnd } = getWeekBorders(new Date(2026, 11, 7, 0, 0));
    assert.equal(weekStart.getTime(), new Date(2026, 11, 7).getTime());
    assert.equal(weekEnd.getTime(), new Date(2026, 11, 14).getTime());
  });

  it("воскресенье 23:59 относится к неделе, начатой в прошлый понедельник", () => {
    const { weekStart, weekEnd } = getWeekBorders(
      new Date(2026, 11, 13, 23, 59),
    );
    assert.equal(weekStart.getTime(), new Date(2026, 11, 7).getTime());
    assert.equal(weekEnd.getTime(), new Date(2026, 11, 14).getTime());
  });

  it("понедельник 00:00 после воскресенья 23:59 открывает новую неделю", () => {
    const sunday = getWeekBorders(new Date(2026, 11, 13, 23, 59)).weekStart;
    const monday = getWeekBorders(new Date(2026, 11, 14, 0, 0)).weekStart;
    assert.notEqual(sunday.getTime(), monday.getTime());
    assert.equal(monday.getTime(), new Date(2026, 11, 14).getTime());
    assert.equal(sunday.getTime(), new Date(2026, 11, 7).getTime());
  });

  it("середина недели не смещает начало", () => {
    const { weekStart } = getWeekBorders(new Date(2026, 11, 9, 13, 45));
    assert.equal(weekStart.getTime(), new Date(2026, 11, 7).getTime());
  });

  it("прошлая неделя заканчивается там, где начинается текущая", () => {
    const previous = getPreviousWeekBorders(NOW);
    assert.equal(
      previous.weekStart.getTime(),
      new Date(2026, 10, 30).getTime(),
    );
    assert.equal(
      previous.weekEnd.getTime(),
      getWeekBorders(NOW).weekStart.getTime(),
    );
  });

  it("shiftWeeks сдвигает на целое число недель", () => {
    assert.equal(
      shiftWeeks(MONDAY, -1).getTime(),
      new Date(2026, 10, 30).getTime(),
    );
    assert.equal(
      shiftWeeks(MONDAY, 2).getTime(),
      new Date(2026, 11, 21).getTime(),
    );
    assert.equal(shiftWeeks(MONDAY, 0).getTime(), MONDAY.getTime());
  });
});

describe("buildWeeklyDigestPayload — пустая неделя", () => {
  const payload = buildWeeklyDigestPayload(emptyInput());

  it("границы недели в payload совпадают с понедельником", () => {
    assert.equal(payload.weekStart, new Date(2026, 11, 7).toISOString());
    assert.equal(payload.weekEnd, new Date(2026, 11, 14).toISOString());
  });

  it("нет тренировок — все счётчики нулевые", () => {
    assert.deepEqual(payload.trainings, {
      total: 0,
      planned: 0,
      active: 0,
      done: 0,
      missed: 0,
      signatures: [],
    });
  });

  it("тоннаж и сложность нулевые, доля факта не определена", () => {
    assert.equal(payload.volume.tonnageKg, 0);
    assert.equal(payload.volume.reps, 0);
    assert.equal(payload.difficulty.planned, 0);
    assert.equal(payload.difficulty.executed, 0);
    assert.equal(payload.difficulty.executedShare, null);
  });

  it("без нагрузки нет групп и нет риска выгорания", () => {
    assert.deepEqual(payload.muscleGroups.top, []);
    assert.equal(payload.muscleGroups.restCnt, 0);
    assert.equal(payload.muscleGroups.total, 0);
    assert.equal(payload.wellness.checkups, 0);
    assert.equal(payload.wellness.avgBurnoutScore, null);
    assert.equal(payload.wellness.burnoutRisk, false);
    assert.equal(payload.wellness.avgSleep, null);
    assert.equal(payload.wellness.preWorkoutTakenShare, null);
    assert.equal(payload.wellness.stressPresentShare, null);
  });

  it("нет рекордов и болезненности", () => {
    assert.equal(payload.records.total, 0);
    assert.equal(payload.records.allTime, 0);
    assert.deepEqual(payload.records.items, []);
    assert.equal(payload.soreness.trainings, 0);
    assert.equal(payload.soreness.entries, 0);
    assert.deepEqual(payload.soreness.byIntensity, {
      NONE: 0,
      LIGHT: 0,
      MODERATE: 0,
      SEVERE: 0,
    });
  });
});

describe("buildWeeklyDigestPayload — неделя с одной тренировкой", () => {
  const payload = buildWeeklyDigestPayload(
    emptyInput({
      trainings: [
        makeTraining({
          id: 1,
          plannedTo: new Date(2026, 11, 8, 18, 0),
          startedAt: new Date(2026, 11, 8, 18, 10),
          completedAt: new Date(2026, 11, 8, 19, 0),
          difficultyScore: 50,
          executedDifficultyScore: 40,
          muscleSignature: "sig-a",
          exercises: [{ liftedSum: 1200, liftedCountTotal: 30 }],
        }),
      ],
      loads: [
        makeLoad({
          muscleGroupId: 1,
          title: "Спина",
          plannedLoad: 50,
          executedLoad: 40,
          agonyCnt: 3,
        }),
      ],
    }),
  );

  it("одна выполненная тренировка", () => {
    assert.equal(payload.trainings.total, 1);
    assert.equal(payload.trainings.done, 1);
    assert.equal(payload.trainings.missed, 0);
    assert.deepEqual(payload.trainings.signatures, ["sig-a"]);
  });

  it("единственная группа забирает всю нагрузку", () => {
    assert.equal(payload.muscleGroups.top.length, 1);
    assert.equal(payload.muscleGroups.top[0].title, "Спина");
    assert.ok(Math.abs(payload.muscleGroups.top[0].share - 100) < 0.001);
    assert.equal(payload.muscleGroups.restCnt, 0);
  });

  it("тоннаж и сложность берутся из единственной тренировки", () => {
    assert.equal(payload.volume.tonnageKg, 1200);
    assert.equal(payload.volume.reps, 30);
    assert.equal(payload.volume.formatted, "1.2 т");
    assert.equal(payload.difficulty.planned, 50);
    assert.equal(payload.difficulty.executed, 40);
    assert.ok(Math.abs((payload.difficulty.executedShare ?? 0) - 80) < 0.001);
  });
});

describe("buildWeeklyDigestPayload — полная неделя", () => {
  const trainings: DigestTraining[] = [
    makeTraining({
      id: 1,
      plannedTo: new Date(2026, 11, 7, 18, 0),
      startedAt: new Date(2026, 11, 7, 18, 5),
      completedAt: new Date(2026, 11, 7, 19, 0),
      difficultyScore: 100,
      executedDifficultyScore: 80,
      muscleSignature: "sig-a",
      exercises: [{ liftedSum: 3000, liftedCountTotal: 40 }],
    }),
    makeTraining({
      id: 2,
      plannedTo: new Date(2026, 11, 9, 18, 0),
      startedAt: new Date(2026, 11, 9, 18, 5),
      completedAt: new Date(2026, 11, 9, 19, 0),
      difficultyScore: 120,
      executedDifficultyScore: 110,
      muscleSignature: "sig-b",
      exercises: [{ liftedSum: 2000, liftedCountTotal: 30 }],
    }),
    makeTraining({
      id: 3,
      plannedTo: new Date(2026, 11, 10, 19, 0), // четверг, не начата, now — пятница
      difficultyScore: 90,
    }),
    makeTraining({
      id: 4,
      plannedTo: new Date(2026, 11, 11, 19, 0), // сегодня, ещё не начата
      difficultyScore: 70,
    }),
    makeTraining({
      id: 5,
      plannedTo: new Date(2026, 11, 12, 12, 0),
      startedAt: new Date(2026, 11, 12, 12, 5),
      difficultyScore: 60,
      executedDifficultyScore: 5,
    }),
  ];

  const loads: DigestMuscleLoad[] = [
    makeLoad({
      muscleGroupId: 1,
      title: "Спина",
      plannedLoad: 40,
      executedLoad: 30,
      agonyCnt: 3,
    }),
    makeLoad({
      muscleGroupId: 2,
      title: "Плечи",
      plannedLoad: 20,
      executedLoad: 15,
      agonyCnt: 1,
    }),
    makeLoad({
      muscleGroupId: 1,
      title: "Спина",
      plannedLoad: 60,
      executedLoad: 55,
      agonyCnt: 4,
    }),
    makeLoad({
      muscleGroupId: 3,
      title: "Ноги",
      plannedLoad: 30,
      executedLoad: 25,
      agonyCnt: 2,
    }),
    makeLoad({
      muscleGroupId: 1,
      title: "Спина",
      plannedLoad: 10,
      executedLoad: 0,
      agonyCnt: 1,
    }),
    makeLoad({
      muscleGroupId: 3,
      title: "Ноги",
      plannedLoad: 25,
      executedLoad: 0,
      agonyCnt: 1,
    }),
    makeLoad({
      muscleGroupId: 4,
      title: "Руки",
      plannedLoad: 15,
      executedLoad: 5,
      agonyCnt: 2,
    }),
  ];

  const checkups: DigestCheckup[] = [
    makeCheckup({
      sleep: 4,
      nutrition: 3,
      preWorkoutTaken: true,
      stressPresent: false,
      burnoutScore: 4,
    }),
    makeCheckup({
      sleep: 2,
      nutrition: 5,
      preWorkoutTaken: false,
      stressPresent: true,
      burnoutExhaustion: 3,
      burnoutDistance: 4,
      burnoutCognitive: 3,
      burnoutEmotional: 4,
    }),
  ];

  const records: DigestRecord[] = [
    makeRecord({ id: 1, isAllTime: true, value: 120, previousValue: 110 }),
    makeRecord({
      id: 2,
      type: PersonalRecordType.MAX_VOLUME,
      isAllTime: false,
      value: 4200,
      previousValue: null,
      achievedAt: new Date(2026, 11, 9, 19, 0),
    }),
  ];

  const soreness: DigestSoreness[] = [
    {
      trainingId: 1,
      daysAfter: 2,
      entries: [
        { muscleId: 1, intensity: SorenessIntensity.MODERATE },
        { muscleId: 2, intensity: SorenessIntensity.SEVERE },
        { muscleId: 3, intensity: SorenessIntensity.LIGHT },
        { muscleId: 4, intensity: SorenessIntensity.NONE },
      ],
    },
  ];

  const payload = buildWeeklyDigestPayload(
    emptyInput({ trainings, loads, checkups, records, soreness }),
  );

  it("раскладывает тренировки по статусам", () => {
    assert.equal(payload.trainings.total, 5);
    assert.equal(payload.trainings.done, 2);
    assert.equal(payload.trainings.missed, 1);
    assert.equal(payload.trainings.planned, 1);
    assert.equal(payload.trainings.active, 1);
    assert.deepEqual(payload.trainings.signatures, ["sig-a", "sig-b"]);
  });

  it("складывает тоннаж и повторы по всем упражнениям", () => {
    assert.equal(payload.volume.tonnageKg, 5000);
    assert.equal(payload.volume.reps, 70);
    assert.equal(payload.volume.formatted, "5.0 т");
  });

  it("суммирует плановую и фактическую сложность", () => {
    assert.equal(payload.difficulty.planned, 440);
    assert.equal(payload.difficulty.executed, 195);
    assert.ok(Math.abs((payload.difficulty.executedShare ?? 0) - 44.32) < 0.01);
  });

  it("агрегирует нагрузку по группам и отдаёт топ с остатком", () => {
    assert.equal(payload.muscleGroups.basis, "load");
    assert.deepEqual(
      payload.muscleGroups.top.map((group) => group.title),
      ["Спина", "Ноги", "Плечи"],
    );
    assert.equal(payload.muscleGroups.top[0].muscleGroupId, 1);
    assert.equal(payload.muscleGroups.top[0].plannedLoad, 110);
    assert.equal(payload.muscleGroups.top[0].executedLoad, 85);
    assert.ok(Math.abs(payload.muscleGroups.top[0].share - 65.38) < 0.01);
    assert.equal(payload.muscleGroups.restCnt, 1);
    assert.ok(Math.abs(payload.muscleGroups.restShare - 3.85) < 0.01);
    assert.equal(payload.muscleGroups.total, 130);
  });

  it("доли групп в сумме с остатком дают 100%", () => {
    const total =
      payload.muscleGroups.top.reduce((sum, group) => sum + group.share, 0) +
      payload.muscleGroups.restShare;
    assert.ok(Math.abs(total - 100) < 0.05);
  });

  it("считает средний burnoutScore и риск выгорания", () => {
    assert.equal(payload.wellness.checkups, 2);
    // 4.0 из поля и (3+4+3+4)/4 = 3.5 из ответов BAT-4
    assert.ok(Math.abs((payload.wellness.avgBurnoutScore ?? 0) - 3.75) < 0.001);
    assert.equal(payload.wellness.burnoutRisk, true);
    assert.equal(payload.wellness.burnoutThreshold, 3.5);
    assert.ok(Math.abs((payload.wellness.avgSleep ?? 0) - 3) < 0.001);
    // по одному ответу «да» на каждый переключатель из двух ответивших
    assert.equal(payload.wellness.preWorkoutTakenShare, 50);
    assert.equal(payload.wellness.stressPresentShare, 50);
  });

  it("перечисляет рекорды недели с приростом", () => {
    assert.equal(payload.records.total, 2);
    assert.equal(payload.records.allTime, 1);
    assert.equal(payload.records.items[0].delta, 10);
    assert.equal(payload.records.items[1].delta, null);
    assert.equal(payload.records.items[0].actionTitle, "Жим лёжа");
    assert.equal(
      payload.records.items[0].achievedAt,
      new Date(2026, 11, 8, 12, 0).toISOString(),
    );
  });

  it("считает болезненность по интенсивности", () => {
    assert.equal(payload.soreness.trainings, 1);
    assert.equal(payload.soreness.entries, 4);
    assert.deepEqual(payload.soreness.byIntensity, {
      NONE: 1,
      LIGHT: 1,
      MODERATE: 1,
      SEVERE: 1,
    });
  });

  it("ограничивает число подробных рекордов, но не счётчик", () => {
    const limited = buildWeeklyDigestPayload(
      emptyInput({
        trainings,
        loads,
        checkups,
        records,
        soreness,
        recordsLimit: 1,
      }),
    );
    assert.equal(limited.records.total, 2);
    assert.equal(limited.records.items.length, 1);
  });
});

describe("buildWeeklyDigestPayload — граничные случаи", () => {
  it("без фактической нагрузки показывает плановую", () => {
    const payload = buildWeeklyDigestPayload(
      emptyInput({
        loads: [
          makeLoad({
            muscleGroupId: 1,
            title: "Спина",
            plannedLoad: 30,
            executedLoad: 0,
          }),
          makeLoad({
            muscleGroupId: 2,
            title: "Руки",
            plannedLoad: 10,
            executedLoad: 0,
          }),
        ],
      }),
    );
    assert.equal(payload.muscleGroups.basis, "load");
    assert.deepEqual(
      payload.muscleGroups.top.map((group) => group.title),
      ["Спина", "Руки"],
    );
    assert.ok(Math.abs(payload.muscleGroups.top[0].share - 75) < 0.01);
    assert.equal(payload.muscleGroups.total, 40);
  });

  it("без пересчитанной нагрузки падает на счётчик упражнений", () => {
    const payload = buildWeeklyDigestPayload(
      emptyInput({
        loads: [
          makeLoad({ muscleGroupId: 1, title: "Спина", agonyCnt: 3 }),
          makeLoad({ muscleGroupId: 2, title: "Руки", agonyCnt: 1 }),
        ],
      }),
    );
    assert.equal(payload.muscleGroups.basis, "count");
    assert.ok(Math.abs(payload.muscleGroups.top[0].share - 75) < 0.01);
  });

  it("не считает burnoutScore по неполным ответам BAT-4", () => {
    const payload = buildWeeklyDigestPayload(
      emptyInput({
        checkups: [makeCheckup({ burnoutExhaustion: 5, burnoutDistance: 5 })],
      }),
    );
    assert.equal(payload.wellness.avgBurnoutScore, null);
    assert.equal(payload.wellness.burnoutRisk, false);
  });

  it("ниже порога риск выгорания не выставляется", () => {
    const payload = buildWeeklyDigestPayload(
      emptyInput({ checkups: [makeCheckup({ burnoutScore: 2 })] }),
    );
    assert.ok(Math.abs((payload.wellness.avgBurnoutScore ?? 0) - 2) < 0.001);
    assert.equal(payload.wellness.burnoutRisk, false);
  });

  it("тренировка без подписи не попадает в список подписей", () => {
    const payload = buildWeeklyDigestPayload(
      emptyInput({
        trainings: [
          makeTraining({
            id: 1,
            plannedTo: new Date(2026, 11, 8),
            muscleSignature: null,
          }),
          makeTraining({
            id: 2,
            plannedTo: new Date(2026, 11, 9),
            muscleSignature: "sig-a",
          }),
        ],
      }),
    );
    assert.deepEqual(payload.trainings.signatures, ["sig-a"]);
  });

  it("любой день недели приводится к понедельнику", () => {
    const payload = buildWeeklyDigestPayload(
      emptyInput({ weekStart: new Date(2026, 11, 13, 23, 59) }),
    );
    assert.equal(payload.weekStart, new Date(2026, 11, 7).toISOString());
  });
});
