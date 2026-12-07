import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RECOVERY_WINDOW_HOURS,
  findRecoveryConflicts,
  recoveryConflictKeys,
} from "@/core/detectors/recovery";
import type { Training, TrainingMuscleLoad } from "@prisma/client";

type TrainingLite = Pick<Training, "id" | "plannedTo">;
type LoadLite = Pick<TrainingMuscleLoad, "trainingId" | "muscleGroupId">;

function training(id: number, iso: string): TrainingLite {
  return { id, plannedTo: new Date(iso) };
}

function load(trainingId: number, muscleGroupId: number): LoadLite {
  return { trainingId, muscleGroupId };
}

describe("findRecoveryConflicts", () => {
  it("пустой вход — пустой результат", () => {
    assert.deepEqual(findRecoveryConflicts([], []), []);
  });

  it("одна тренировка — конфликтов нет", () => {
    assert.deepEqual(
      findRecoveryConflicts([training(1, "2026-10-01T10:00:00Z")], [load(1, 1)]),
      [],
    );
  });

  it("ровно 72 часа — конфликта нет", () => {
    const conflicts = findRecoveryConflicts(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-04T10:00:00Z"),
      ],
      [load(1, 1), load(2, 1)],
    );
    assert.deepEqual(conflicts, []);
  });

  it("меньше 72 часов — конфликт есть", () => {
    const conflicts = findRecoveryConflicts(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-04T09:59:00Z"),
      ],
      [load(1, 1), load(2, 1)],
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].trainingId, 2);
    assert.equal(conflicts[0].previousTrainingId, 1);
    assert.equal(conflicts[0].muscleGroupId, 1);
    assert.equal(conflicts[0].hoursBetween, 71);
    assert.equal(conflicts[0].windowHours, DEFAULT_RECOVERY_WINDOW_HOURS);
  });

  it("та же группа в разные дни без пересечения окна — конфликтов нет", () => {
    const conflicts = findRecoveryConflicts(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-05T10:00:00Z"),
        training(3, "2026-10-09T10:00:00Z"),
      ],
      [load(1, 1), load(2, 1), load(3, 1)],
    );
    assert.deepEqual(conflicts, []);
  });

  it("разные группы в один день не конфликтуют", () => {
    const conflicts = findRecoveryConflicts(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-01T12:00:00Z"),
      ],
      [load(1, 1), load(2, 2)],
    );
    assert.deepEqual(conflicts, []);
  });

  it("берёт ближайшую предыдущую тренировку, а не самую первую", () => {
    // 1 → 2 далеко, 2 → 3 близко: конфликт должен быть между 2 и 3
    const conflicts = findRecoveryConflicts(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-10T10:00:00Z"),
        training(3, "2026-10-11T10:00:00Z"),
      ],
      [load(1, 1), load(2, 1), load(3, 1)],
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].trainingId, 3);
    assert.equal(conflicts[0].previousTrainingId, 2);
    assert.equal(conflicts[0].hoursBetween, 24);
  });

  it("окно задаётся аргументом", () => {
    const trainings = [
      training(1, "2026-10-01T10:00:00Z"),
      training(2, "2026-10-03T10:00:00Z"), // 48 часов
    ];
    const loads = [load(1, 1), load(2, 1)];

    assert.equal(findRecoveryConflicts(trainings, loads).length, 1);
    assert.equal(
      findRecoveryConflicts(trainings, loads, { windowHours: 24 }).length,
      0,
    );
  });

  it("игнорирует тренировки без нагрузки на группу", () => {
    const conflicts = findRecoveryConflicts(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-01T12:00:00Z"),
        training(3, "2026-10-01T14:00:00Z"),
      ],
      [load(1, 1), load(3, 1)], // средняя тренировка группу не трогала
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].previousTrainingId, 1);
    assert.equal(conflicts[0].trainingId, 3);
  });

  it("сортирует вход по дате", () => {
    const conflicts = findRecoveryConflicts(
      [
        training(2, "2026-10-02T10:00:00Z"),
        training(1, "2026-10-01T10:00:00Z"),
      ],
      [load(1, 1), load(2, 1)],
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].previousTrainingId, 1);
    assert.equal(conflicts[0].trainingId, 2);
  });
});

describe("recoveryConflictKeys", () => {
  it("строит ключи training:group", () => {
    const keys = recoveryConflictKeys([
      {
        trainingId: 2,
        previousTrainingId: 1,
        muscleGroupId: 3,
        hoursBetween: 10,
        windowHours: 72,
      },
    ]);
    assert.ok(keys.has("2:3"));
    assert.ok(!keys.has("1:3"));
  });
});
