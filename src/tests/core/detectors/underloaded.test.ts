import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SorenessIntensity } from "@prisma/client";
import {
  DEFAULT_UNDERLOADED_WINDOW,
  UNDERLOADED_LOW_SHARE,
  UNDERLOADED_MIN_TRAININGS,
  detectUnderLoadedMuscles,
} from "@/core/detectors/underloaded";
import type { MuscleSorenessEntry, TrainingMuscleStat } from "@prisma/client";

type StatLite = Pick<
  TrainingMuscleStat,
  "muscleId" | "asAgonyCnt" | "asSynerCnt"
> & { muscleTitle: string; groupTitle: string };
type SorenessLite = Pick<MuscleSorenessEntry, "muscleId" | "intensity">;

type TrainingInput = {
  trainingId: number;
  completedAt: Date | null;
  stats: StatLite[];
  soreness: SorenessLite[];
};

function stat(muscleId: number, asAgonyCnt = 1, asSynerCnt = 0): StatLite {
  return {
    muscleId,
    asAgonyCnt,
    asSynerCnt,
    muscleTitle: `Мышца ${muscleId}`,
    groupTitle: `Группа ${muscleId}`,
  };
}

function training(
  trainingId: number,
  day: number,
  stats: StatLite[],
  soreness: SorenessLite[] = [],
): TrainingInput {
  return {
    trainingId,
    completedAt: new Date(Date.UTC(2026, 0, day)),
    stats,
    soreness,
  };
}

function soreness(muscleId: number, intensity: SorenessIntensity): SorenessLite {
  return { muscleId, intensity };
}

describe("detectUnderLoadedMuscles", () => {
  it("пустой вход — пустой результат", () => {
    assert.deepEqual(detectUnderLoadedMuscles([]), []);
  });

  it("мышца тренировалась один раз — не считается", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
    ]);
    assert.deepEqual(result, []);
  });

  it("две тренировки и оба раза низкая болезненность — недогружена", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
      training(2, 5, [stat(1)], [soreness(1, SorenessIntensity.LIGHT)]),
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].muscleId, 1);
    assert.equal(result[0].trainedCount, 2);
    assert.equal(result[0].lowSorenessCount, 2);
    assert.ok(Math.abs(result[0].lowSorenessShare - 1) < 1e-9);
  });

  it("граница 50%: 1 из 2 — не недогружена (нужно строго больше)", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
      training(2, 5, [stat(1)], [soreness(1, SorenessIntensity.SEVERE)]),
    ]);
    assert.deepEqual(result, []);
  });

  it("чуть больше 50%: 2 из 3 — недогружена", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
      training(2, 5, [stat(1)], [soreness(1, SorenessIntensity.LIGHT)]),
      training(3, 9, [stat(1)], [soreness(1, SorenessIntensity.MODERATE)]),
    ]);
    assert.equal(result.length, 1);
    assert.ok(Math.abs(result[0].lowSorenessShare - 2 / 3) < 1e-9);
  });

  it("отсутствующая запись болезненности считается NONE", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1)], []),
      training(2, 5, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].lowSorenessCount, 2);
  });

  it("мышца без работы (нет ни агониста, ни синергиста) не учитывается", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1, 0, 0)], [soreness(1, SorenessIntensity.NONE)]),
      training(2, 5, [stat(1, 0, 0)], [soreness(1, SorenessIntensity.NONE)]),
    ]);
    assert.deepEqual(result, []);
  });

  it("синергист тоже считается работой", () => {
    const result = detectUnderLoadedMuscles([
      training(1, 1, [stat(1, 0, 2)], [soreness(1, SorenessIntensity.NONE)]),
      training(2, 5, [stat(1, 0, 1)], [soreness(1, SorenessIntensity.LIGHT)]),
    ]);
    assert.equal(result.length, 1);
  });

  it("окно: берутся только последние тренировки", () => {
    const trainings = [
      // старые тренировки с высокой болезненностью — вне окна по умолчанию (5)
      training(1, 1, [stat(1)], [soreness(1, SorenessIntensity.SEVERE)]),
      training(2, 2, [stat(1)], [soreness(1, SorenessIntensity.SEVERE)]),
      training(3, 3, [stat(1)], [soreness(1, SorenessIntensity.SEVERE)]),
      training(4, 4, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
      training(5, 5, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
      training(6, 6, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
    ];

    // окно 3: последние три — все с низкой болезненностью, 3 из 3 > 0.5
    const narrow = detectUnderLoadedMuscles(trainings, { window: 3 });
    assert.equal(narrow.length, 1);
    assert.equal(narrow[0].trainedCount, 3);
    assert.equal(narrow[0].lowSorenessCount, 3);

    // окно 6: 3 из 6 = 0.5 — не строго больше порога
    const wide = detectUnderLoadedMuscles(trainings, { window: 6 });
    assert.deepEqual(wide, []);
  });

  it("окно по умолчанию — 5 тренировок", () => {
    const trainings = Array.from({ length: 8 }, (_, i) =>
      training(
        i + 1,
        i + 1,
        [stat(1)],
        [soreness(1, i < 3 ? SorenessIntensity.SEVERE : SorenessIntensity.NONE)],
      ),
    );
    // последние 5 (индексы 3..7) — все NONE, 5 из 5
    const result = detectUnderLoadedMuscles(trainings);
    assert.equal(result.length, 1);
    assert.equal(result[0].trainedCount, DEFAULT_UNDERLOADED_WINDOW);
  });

  it("тренировки без completedAt игнорируются", () => {
    const result = detectUnderLoadedMuscles([
      {
        trainingId: 1,
        completedAt: null,
        stats: [stat(1)],
        soreness: [soreness(1, SorenessIntensity.NONE)],
      },
      {
        trainingId: 2,
        completedAt: null,
        stats: [stat(1)],
        soreness: [soreness(1, SorenessIntensity.NONE)],
      },
    ]);
    assert.deepEqual(result, []);
  });

  it("сортирует по доле низкой болезненности и режет по limit", () => {
    const result = detectUnderLoadedMuscles(
      [
        training(1, 1, [stat(1), stat(2)], [
          soreness(1, SorenessIntensity.NONE),
          soreness(2, SorenessIntensity.NONE),
        ]),
        training(2, 5, [stat(1), stat(2)], [
          soreness(1, SorenessIntensity.NONE),
          soreness(2, SorenessIntensity.NONE),
        ]),
        training(3, 9, [stat(1), stat(2)], [
          soreness(1, SorenessIntensity.SEVERE),
          soreness(2, SorenessIntensity.NONE),
        ]),
      ],
      { limit: 1 },
    );
    assert.equal(result.length, 1);
    assert.equal(result[0].muscleId, 2);
    assert.ok(Math.abs(result[0].lowSorenessShare - 1) < 1e-9);
  });

  it("пороги задаются аргументами", () => {
    const trainings = [
      training(1, 1, [stat(1)], [soreness(1, SorenessIntensity.NONE)]),
      training(2, 5, [stat(1)], [soreness(1, SorenessIntensity.SEVERE)]),
    ];
    // при пороге 0.4 доля 0.5 уже считается недогрузкой
    const result = detectUnderLoadedMuscles(trainings, {
      lowShareThreshold: 0.4,
    });
    assert.equal(result.length, 1);
    assert.equal(UNDERLOADED_MIN_TRAININGS, 2);
    assert.equal(UNDERLOADED_LOW_SHARE, 0.5);
  });
});
