// Старая шкала 1–5 не означала «неизвестно» в значении 3: история конвертируется
// целиком, всё, что ниже 4, считаем ответом «нет».
export const LEGACY_FLAG_THRESHOLD = 4;

export function legacyWellbeingToFlag(
  value: number,
  threshold = LEGACY_FLAG_THRESHOLD,
): boolean {
  return value >= threshold;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Дни с момента последней выполненной тренировки. Пропущенная тренировка
 * счётчик не обнуляет — считается по факту (`completedAt`), а не по плану.
 */
export function daysSinceLastTraining(
  completedDates: (Date | null | undefined)[],
  now: Date = new Date(),
): number | null {
  let last: Date | null = null;
  for (const date of completedDates) {
    if (!date) continue;
    if (!last || date > last) last = date;
  }
  if (!last) return null;
  return Math.max(0, Math.floor((now.getTime() - last.getTime()) / DAY_MS));
}

/** Доля ответов «да» среди тех, кто отвечал; `null`, если ответов нет. */
export function shareOfFlags(
  flags: (boolean | null | undefined)[],
): number | null {
  const answered = flags.filter(
    (flag): flag is boolean => flag !== null && flag !== undefined,
  );
  if (!answered.length) return null;
  return (answered.filter((flag) => flag).length / answered.length) * 100;
}

export type CheckupFlagText = {
  text: string;
  isKnown: boolean;
};

/** Подпись флага для чипов: «принял» / «не принял» / «есть» / «нету». */
export function formatCheckupFlag(
  value: boolean | null,
  labels: { yes: string; no: string },
): CheckupFlagText {
  if (value === null) return { text: "не отвечал", isKnown: false };
  return { text: value ? labels.yes : labels.no, isKnown: true };
}
