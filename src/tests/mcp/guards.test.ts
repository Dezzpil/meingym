import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { McpAuthContext } from "@/mcp/auth";
import {
  checkApproachesEditable,
  checkDifficultyLimit,
  checkDuplicateExercise,
  checkPlannedToNotPast,
  checkTrainingEditable,
  requireWriteScope,
} from "@/mcp/guards";

const readOnly: McpAuthContext = { tokenId: 1, userId: "u1", scopes: ["read"] };
const writable: McpAuthContext = {
  tokenId: 2,
  userId: "u1",
  scopes: ["read", "write"],
};

const now = new Date("2026-12-10T12:00:00Z");
const days = (count: number) =>
  new Date(now.getTime() + count * 24 * 60 * 60 * 1000);

const placeholder = {
  executedAt: null,
  liftedCount: 0,
  liftedWeight: 0,
  isPassed: false,
};

describe("requireWriteScope()", () => {
  it("отклоняет токен только на чтение", () => {
    const result = requireWriteScope(readOnly);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /scope write/);
  });

  it("пропускает токен со scope write", () => {
    assert.equal(requireWriteScope(writable).ok, true);
  });
});

describe("checkTrainingEditable()", () => {
  it("пропускает не начатую тренировку", () => {
    assert.equal(
      checkTrainingEditable({ startedAt: null, completedAt: null }).ok,
      true,
    );
  });

  it("отклоняет начатую тренировку", () => {
    const result = checkTrainingEditable({ startedAt: now, completedAt: null });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /начата/);
  });

  it("отклоняет завершённую тренировку", () => {
    const result = checkTrainingEditable({
      startedAt: null,
      completedAt: now,
    });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /завершена/);
  });
});

describe("checkApproachesEditable()", () => {
  it("пропускает заготовки подходов", () => {
    assert.equal(checkApproachesEditable([placeholder, placeholder]).ok, true);
  });

  it("пропускает отсутствие подходов", () => {
    assert.equal(checkApproachesEditable([]).ok, true);
  });

  it("отклоняет подходы с данными, даже если тренировка не начата", () => {
    const variants = [
      { ...placeholder, executedAt: now },
      { ...placeholder, liftedCount: 5 },
      { ...placeholder, liftedWeight: 60 },
      { ...placeholder, isPassed: true },
    ];

    for (const execution of variants) {
      const result = checkApproachesEditable([placeholder, execution]);
      assert.equal(result.ok, false);
      assert.match(result.ok ? "" : result.error, /подходы с данными/);
    }
  });
});

describe("checkPlannedToNotPast()", () => {
  it("отклоняет прошедшую дату", () => {
    const result = checkPlannedToNotPast(days(-3), now);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /будущую дату/);
  });

  it("пропускает будущую дату", () => {
    assert.equal(checkPlannedToNotPast(days(1), now).ok, true);
  });

  it("пропускает сегодняшнюю дату", () => {
    assert.equal(checkPlannedToNotPast(now, now).ok, true);
  });
});

describe("checkDuplicateExercise()", () => {
  it("отклоняет движение, которое уже есть в тренировке", () => {
    const result = checkDuplicateExercise([1, 2, 3], 2);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /уже присутствует/);
  });

  it("пропускает новое движение", () => {
    assert.equal(checkDuplicateExercise([1, 2, 3], 4).ok, true);
    assert.equal(checkDuplicateExercise([], 4).ok, true);
  });
});

describe("checkDifficultyLimit()", () => {
  it("не предупреждает в пределах лимита", () => {
    assert.equal(checkDifficultyLimit(50, 100).warning, null);
  });

  it("предупреждает, но не блокирует", () => {
    const { warning } = checkDifficultyLimit(150, 100);
    assert.ok(warning);
    assert.match(warning, /150/);
  });
});
