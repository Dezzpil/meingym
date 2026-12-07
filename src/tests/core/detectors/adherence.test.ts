import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeAdherence } from "@/core/detectors/adherence";
import type { Training } from "@prisma/client";

type TrainingLite = Pick<
  Training,
  "id" | "plannedTo" | "startedAt" | "completedAt"
>;

const NOW = new Date("2026-10-15T12:00:00Z");

function training(
  id: number,
  plannedTo: string,
  startedAt: string | null = null,
  completedAt: string | null = null,
): TrainingLite {
  return {
    id,
    plannedTo: new Date(plannedTo),
    startedAt: startedAt ? new Date(startedAt) : null,
    completedAt: completedAt ? new Date(completedAt) : null,
  };
}

describe("computeAdherence", () => {
  it("пустой период — нули и null-ставка", () => {
    const result = computeAdherence([], NOW);
    assert.equal(result.total, 0);
    assert.equal(result.done, 0);
    assert.equal(result.missed, 0);
    assert.equal(result.decided, 0);
    assert.equal(result.adherenceRate, null);
    assert.equal(result.adherencePercent, null);
    assert.deepEqual(result.missedTrainings, []);
  });

  it("все тренировки выполнены — ставка 1", () => {
    const result = computeAdherence(
      [
        training(1, "2026-10-01T10:00:00Z", "2026-10-01T10:00:00Z", "2026-10-01T11:00:00Z"),
        training(2, "2026-10-08T10:00:00Z", "2026-10-08T10:00:00Z", "2026-10-08T11:00:00Z"),
      ],
      NOW,
    );
    assert.equal(result.done, 2);
    assert.equal(result.missed, 0);
    assert.equal(result.decided, 2);
    assert.ok(Math.abs((result.adherenceRate ?? 0) - 1) < 1e-9);
    assert.ok(Math.abs((result.adherencePercent ?? 0) - 100) < 1e-9);
  });

  it("все тренировки пропущены — ставка 0", () => {
    const result = computeAdherence(
      [
        training(1, "2026-10-01T10:00:00Z"),
        training(2, "2026-10-08T10:00:00Z"),
      ],
      NOW,
    );
    assert.equal(result.done, 0);
    assert.equal(result.missed, 2);
    assert.ok(Math.abs(result.adherenceRate ?? -1) < 1e-9);
    assert.equal(result.missedTrainings.length, 2);
    assert.equal(result.missedTrainings[0].id, 1);
  });

  it("тренировка сегодня без старта — ещё planned, а не missed", () => {
    const result = computeAdherence(
      [training(1, "2026-10-15T18:00:00Z")],
      new Date("2026-10-15T12:00:00Z"),
    );
    assert.equal(result.planned, 1);
    assert.equal(result.missed, 0);
    assert.equal(result.decided, 0);
    assert.equal(result.adherenceRate, null);
  });

  it("начатая, но не завершённая тренировка — active", () => {
    const result = computeAdherence(
      [training(1, "2026-10-10T10:00:00Z", "2026-10-10T10:05:00Z")],
      NOW,
    );
    assert.equal(result.active, 1);
    assert.equal(result.decided, 0);
  });

  it("смешанный период: ставка считается по решённым", () => {
    const result = computeAdherence(
      [
        training(1, "2026-10-01T10:00:00Z", "2026-10-01T10:00:00Z", "2026-10-01T11:00:00Z"),
        training(2, "2026-10-05T10:00:00Z", "2026-10-05T10:00:00Z", "2026-10-05T11:00:00Z"),
        training(3, "2026-10-09T10:00:00Z"), // пропущена
        training(4, "2026-10-20T10:00:00Z"), // ещё только предстоит
      ],
      NOW,
    );
    assert.equal(result.total, 4);
    assert.equal(result.done, 2);
    assert.equal(result.missed, 1);
    assert.equal(result.planned, 1);
    assert.equal(result.decided, 3);
    assert.ok(Math.abs((result.adherenceRate ?? 0) - 2 / 3) < 1e-9);
    assert.ok(Math.abs((result.adherencePercent ?? 0) - (200 / 3)) < 1e-9);
    assert.deepEqual(
      result.missedTrainings.map((item) => item.id),
      [3],
    );
  });

  it("завершённая тренировка важнее даты: вчерашняя завершённая — done", () => {
    const result = computeAdherence(
      [training(1, "2026-10-14T10:00:00Z", null, "2026-10-14T11:00:00Z")],
      NOW,
    );
    assert.equal(result.done, 1);
    assert.equal(result.missed, 0);
  });
});
