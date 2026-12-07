import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_FLAG_THRESHOLD,
  daysSinceLastTraining,
  formatCheckupFlag,
  legacyWellbeingToFlag,
  shareOfFlags,
} from "@/core/checkup";

describe("legacyWellbeingToFlag", () => {
  it("4 и 5 со старой шкалы становятся «да»", () => {
    assert.equal(legacyWellbeingToFlag(4), true);
    assert.equal(legacyWellbeingToFlag(5), true);
  });

  it("1–3 становятся «нет»: «нормально» не считаем принятием", () => {
    assert.equal(legacyWellbeingToFlag(1), false);
    assert.equal(legacyWellbeingToFlag(3), false);
  });

  it("порог можно переопределить", () => {
    assert.equal(LEGACY_FLAG_THRESHOLD, 4);
    assert.equal(legacyWellbeingToFlag(3, 3), true);
  });
});

describe("daysSinceLastTraining", () => {
  const now = new Date(2026, 11, 7, 18, 0);

  it("нет выполненной тренировки — null", () => {
    assert.equal(daysSinceLastTraining([], now), null);
    assert.equal(daysSinceLastTraining([null, undefined], now), null);
  });

  it("считает по самой поздной completedAt", () => {
    const dates = [
      new Date(2026, 11, 1, 10, 0),
      new Date(2026, 11, 5, 10, 0),
      new Date(2026, 11, 3, 10, 0),
    ];
    assert.equal(daysSinceLastTraining(dates, now), 2);
  });

  it("округляет вниз до полных суток", () => {
    assert.equal(daysSinceLastTraining([new Date(2026, 11, 6, 19, 0)], now), 0);
    assert.equal(daysSinceLastTraining([new Date(2026, 11, 5, 18, 0)], now), 2);
  });

  it("будущая дата не даёт отрицательного счётчика", () => {
    assert.equal(daysSinceLastTraining([new Date(2026, 11, 9, 10, 0)], now), 0);
  });

  it("пропущенные тренировки не обнуляют счётчик", () => {
    const dates = [null, new Date(2026, 10, 27, 10, 0), undefined];
    assert.equal(daysSinceLastTraining(dates, now), 10);
  });
});

describe("shareOfFlags", () => {
  it("нет ни одного ответа — null, а не 0%", () => {
    assert.equal(shareOfFlags([]), null);
    assert.equal(shareOfFlags([null, undefined]), null);
  });

  it("доля считается только среди ответивших", () => {
    assert.equal(shareOfFlags([true, false, null, undefined]), 50);
    assert.equal(shareOfFlags([true, true, null]), 100);
    assert.equal(shareOfFlags([false, null, false]), 0);
  });
});

describe("formatCheckupFlag", () => {
  const labels = { yes: "принял", no: "не принял" };

  it("null — «не отвечал», и это не «нет»", () => {
    assert.deepEqual(formatCheckupFlag(null, labels), {
      text: "не отвечал",
      isKnown: false,
    });
  });

  it("true/false получают свои подписи", () => {
    assert.deepEqual(formatCheckupFlag(true, labels), {
      text: "принял",
      isKnown: true,
    });
    assert.deepEqual(formatCheckupFlag(false, labels), {
      text: "не принял",
      isKnown: true,
    });
  });
});
