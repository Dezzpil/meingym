const DAY_MS = 86_400_000;

export const PLAN_DURATION_WEEKS = [2, 4, 6, 8] as const;
export const PLAN_TRAININGS_PER_WEEK = [2, 3, 4] as const;

/** Дни недели ISO (1 = понедельник) для равномерной раскладки, если пользователь их не задал. */
const DEFAULT_DAY_OFFSETS: Record<number, number[]> = {
  2: [0, 3],
  3: [0, 2, 4],
  4: [0, 1, 3, 5],
};

export type PlanScheduleParams = {
  startDate: Date;
  durationWeeks: number;
  trainingsPerWeek: number;
  /** Дни недели ISO 1..7; пустой массив — равномерная раскладка от дня старта. */
  preferredDays: number[];
  /** "HH:MM" в UTC; null — время начала плана. */
  preferredTime: string | null;
};

export type ScheduledSlot = {
  plannedTo: Date;
  templateId: number | null;
};

export type ShiftableSlot = {
  id: number;
  plannedTo: Date;
  status: "PLANNED" | "MATERIALIZED" | "SKIPPED";
};

export type SlotMove = {
  id: number;
  plannedTo: Date;
  movedFrom: Date | null;
};

export function isoWeekday(date: Date): number {
  const day = date.getUTCDay();
  return day === 0 ? 7 : day;
}

export function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

export function parsePreferredTime(
  value: string | null | undefined,
): { hours: number; minutes: number } | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

function pickEvenly<T>(items: T[], count: number): T[] {
  if (count >= items.length) return [...items];
  if (count === 1) return [items[0]];
  const step = (items.length - 1) / (count - 1);
  const picked = new Set<number>();
  for (let i = 0; i < count; i++) {
    picked.add(Math.round(i * step));
  }
  return Array.from(picked)
    .sort((a, b) => a - b)
    .map((index) => items[index]);
}

/**
 * Дни недели, по которым раскладываются тренировки. preferredDays — верхняя граница
 * допустимых дней: если их меньше, чем тренировок в неделю, недостающие берутся
 * равномерно из остальных дней недели.
 */
export function resolveWeekdays(params: PlanScheduleParams): number[] {
  const { trainingsPerWeek, preferredDays, startDate } = params;
  const start = isoWeekday(startDate);
  const unique = Array.from(
    new Set(
      preferredDays.filter(
        (day) => Number.isInteger(day) && day >= 1 && day <= 7,
      ),
    ),
  ).sort((a, b) => a - b);

  if (unique.length === 0) {
    const offsets = DEFAULT_DAY_OFFSETS[trainingsPerWeek] ?? [0];
    return offsets.map((offset) => ((start - 1 + offset) % 7) + 1);
  }
  if (unique.length >= trainingsPerWeek) {
    return pickEvenly(unique, trainingsPerWeek);
  }

  const rest = [1, 2, 3, 4, 5, 6, 7].filter((day) => !unique.includes(day));
  const extra = pickEvenly(rest, trainingsPerWeek - unique.length);
  return [...unique, ...extra].sort((a, b) => a - b);
}

export function computeEndDate(startDate: Date, durationWeeks: number): Date {
  return new Date(
    startOfUtcDay(startDate).getTime() + durationWeeks * 7 * DAY_MS,
  );
}

/** Слоты на весь период: шаблоны чередуются по кругу в порядке templateIds. */
export function buildSchedule(
  params: PlanScheduleParams,
  templateIds: number[],
): ScheduledSlot[] {
  const startWeekday = isoWeekday(params.startDate);
  const offsets = Array.from(
    new Set(
      resolveWeekdays(params).map((day) => (day - startWeekday + 7) % 7),
    ),
  ).sort((a, b) => a - b);

  const time = parsePreferredTime(params.preferredTime);
  const hours = time ? time.hours : params.startDate.getUTCHours();
  const minutes = time ? time.minutes : params.startDate.getUTCMinutes();
  const base = startOfUtcDay(params.startDate);

  const slots: ScheduledSlot[] = [];
  for (let week = 0; week < params.durationWeeks; week++) {
    for (const offset of offsets) {
      const plannedTo = new Date(base.getTime() + (week * 7 + offset) * DAY_MS);
      plannedTo.setUTCHours(hours, minutes, 0, 0);
      slots.push({
        plannedTo,
        templateId:
          templateIds.length > 0
            ? templateIds[slots.length % templateIds.length]
            : null,
      });
    }
  }
  return slots;
}

/**
 * Перенос слота: сам слот переезжает на новую дату, а при shiftTail все следующие
 * слоты со статусом PLANNED сдвигаются на ту же дельту. Материализованные и
 * пропущенные слоты не трогаются — у них уже есть тренировка или решение.
 */
export function planSlotMove(
  slots: ShiftableSlot[],
  slotId: number,
  newPlannedTo: Date,
  shiftTail: boolean,
): { moves: SlotMove[]; deltaDays: number } {
  const target = slots.find((slot) => slot.id === slotId);
  if (!target) return { moves: [], deltaDays: 0 };

  const deltaMs = newPlannedTo.getTime() - target.plannedTo.getTime();
  const deltaDays = Math.round(deltaMs / DAY_MS);

  const moves: SlotMove[] = [
    { id: target.id, plannedTo: newPlannedTo, movedFrom: target.plannedTo },
  ];

  if (shiftTail && deltaMs !== 0) {
    for (const slot of slots) {
      if (slot.id === target.id) continue;
      if (slot.status !== "PLANNED") continue;
      if (slot.plannedTo.getTime() <= target.plannedTo.getTime()) continue;
      moves.push({
        id: slot.id,
        plannedTo: new Date(slot.plannedTo.getTime() + deltaMs),
        movedFrom: slot.plannedTo,
      });
    }
  }

  return { moves, deltaDays };
}

/** Продление плана, если сдвинутый хвост уехал за текущий конец. */
export function extendEndDate(
  endDate: Date,
  maxPlannedTo: Date,
): { endDate: Date; extendedDays: number } {
  if (maxPlannedTo.getTime() < endDate.getTime()) {
    return { endDate, extendedDays: 0 };
  }
  const next = new Date(startOfUtcDay(maxPlannedTo).getTime() + DAY_MS);
  return {
    endDate: next,
    extendedDays: Math.round(
      (next.getTime() - endDate.getTime()) / DAY_MS,
    ),
  };
}
