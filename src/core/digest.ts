import type { Checkup, PersonalRecord, Training } from "@prisma/client";
import { SorenessIntensity } from "@prisma/client";
import {
  computeMuscleLoadBreakdown,
  formatTonnage,
  resolveTrainingStatus,
  sumTrainingVolume,
  type MuscleLoadSegment,
} from "@/core/trainingSummary";
import {
  BURNOUT_THRESHOLD,
  calculateBurnoutScore,
  isBurnoutRisk,
} from "@/core/burnout";
import { shareOfFlags } from "@/core/checkup";

/**
 * Еженедельный дайджест: чистая сборка payload недели из уже загруженных данных.
 * Никаких запросов в БД — загрузка живёт в `src/jobs/processors/digest.ts`,
 * чтобы этой функцией могли пользоваться и воркер, и MCP-инструмент, и тесты.
 *
 * Нагрузка по группам приходит уже посчитанной (`TrainingMuscleLoad`, который
 * пишет `distributeExerciseLoad` из `src/core/muscleLoad.ts`), поэтому здесь
 * пересчёта долей нет — только агрегация по группе за неделю.
 */

/** Тренировка недели: статусные поля + объём упражнений для тоннажа. */
export type DigestTraining = Pick<
  Training,
  | "id"
  | "plannedTo"
  | "startedAt"
  | "completedAt"
  | "difficultyScore"
  | "executedDifficultyScore"
  | "muscleSignature"
> & {
  exercises: { liftedSum: number; liftedCountTotal: number }[];
};

/** Строка `TrainingMuscleLoad` с названием группы мышц. */
export type DigestMuscleLoad = {
  muscleGroupId: number;
  title: string;
  plannedLoad: number;
  executedLoad: number;
  agonyCnt: number;
};

/** Самочувствие после тренировки: две шкалы 1–5, переключатели и скрининг выгорания BAT-4. */
export type DigestCheckup = Pick<
  Checkup,
  | "sleep"
  | "nutrition"
  | "preWorkoutTaken"
  | "stressPresent"
  | "burnoutExhaustion"
  | "burnoutDistance"
  | "burnoutCognitive"
  | "burnoutEmotional"
  | "burnoutScore"
>;

/** Рекорд недели: `achievedAt` попадает в границы недели. */
export type DigestRecord = Pick<
  PersonalRecord,
  | "id"
  | "actionId"
  | "purpose"
  | "type"
  | "isAllTime"
  | "value"
  | "reps"
  | "trainingId"
  | "achievedAt"
  | "previousValue"
> & {
  actionTitle?: string | null;
};

/** Опрос болезненности по тренировке недели. */
export type DigestSoreness = {
  trainingId: number;
  daysAfter: number;
  entries: { muscleId: number; intensity: SorenessIntensity }[];
};

export type DigestInput = {
  /** Любой момент недели: границы приводятся к понедельнику 00:00 локально. */
  weekStart: Date;
  trainings: DigestTraining[];
  loads: DigestMuscleLoad[];
  checkups: DigestCheckup[];
  records: DigestRecord[];
  soreness: DigestSoreness[];
  /** Момент, относительно которого тренировка считается пропущенной. */
  now?: Date;
  /** Сколько групп мышц попадает в «топ», остальные схлопываются в остаток. */
  topGroupsLimit?: number;
  /** Сколько рекордов перечислять подробно, остальные считаются только числом. */
  recordsLimit?: number;
};

export type DigestMuscleGroup = {
  muscleGroupId: number;
  title: string;
  plannedLoad: number;
  executedLoad: number;
  /** Доля группы в нагрузке недели, % */
  share: number;
};

export type DigestRecordItem = {
  id: number;
  actionId: number;
  actionTitle: string | null;
  purpose: PersonalRecord["purpose"];
  type: PersonalRecord["type"];
  isAllTime: boolean;
  value: number;
  reps: number | null;
  trainingId: number;
  achievedAt: string;
  previousValue: number | null;
  /** Прирост к прежнему лучшему результату; null — если прежнего не было. */
  delta: number | null;
};

export type WeeklyDigestPayload = {
  /** Понедельник 00:00 локально, ISO */
  weekStart: string;
  /** Следующий понедельник 00:00 (исключительно), ISO */
  weekEnd: string;
  trainings: {
    total: number;
    planned: number;
    active: number;
    done: number;
    missed: number;
    /** Уникальные подписи тренировок «про одно и то же» */
    signatures: string[];
  };
  volume: {
    tonnageKg: number;
    reps: number;
    formatted: string;
  };
  difficulty: {
    planned: number;
    executed: number;
    /** Отношение фактической сложности к плановой, %; null — если план нулевой */
    executedShare: number | null;
  };
  muscleGroups: {
    /** load — посчитанная нагрузка, count — запасной вариант по числу упражнений */
    basis: "load" | "count";
    top: DigestMuscleGroup[];
    restShare: number;
    restCnt: number;
    /** Суммарная нагрузка недели по всем группам */
    total: number;
  };
  wellness: {
    checkups: number;
    avgBurnoutScore: number | null;
    burnoutRisk: boolean;
    burnoutThreshold: number;
    avgSleep: number | null;
    avgNutrition: number | null;
    /** Проценты «да» среди тех, кто отвечал на переключатель; null — если ответов нет */
    preWorkoutTakenShare: number | null;
    stressPresentShare: number | null;
  };
  records: {
    total: number;
    allTime: number;
    items: DigestRecordItem[];
  };
  soreness: {
    trainings: number;
    entries: number;
    byIntensity: Record<SorenessIntensity, number>;
  };
};

const DEFAULT_TOP_GROUPS = 3;
const DEFAULT_RECORDS_LIMIT = 20;

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function average(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Границы недели: понедельник 00:00 локально — начало, следующий понедельник
 * 00:00 — конец (исключительно). Воскресенье 23:59 относится к неделе, которая
 * началась в прошлый понедельник, а понедельник 00:00 открывает новую.
 */
export function getWeekBorders(date: Date): { weekStart: Date; weekEnd: Date } {
  // getDay(): 0 — воскресенье, 1 — понедельник; смещение до понедельника
  const offset = (date.getDay() + 6) % 7;
  const weekStart = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - offset,
  );
  const weekEnd = new Date(
    weekStart.getFullYear(),
    weekStart.getMonth(),
    weekStart.getDate() + 7,
  );
  return { weekStart, weekEnd };
}

/** Полностью прошедшая неделя относительно `now` — то, что собирает воркер. */
export function getPreviousWeekBorders(now: Date): {
  weekStart: Date;
  weekEnd: Date;
} {
  const { weekStart } = getWeekBorders(now);
  return { weekStart: shiftWeeks(weekStart, -1), weekEnd: weekStart };
}

/** Сдвиг на целое число недель с сохранением локального полуночного времени. */
export function shiftWeeks(date: Date, weeks: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + weeks * 7,
  );
}

function resolveBurnoutScore(checkup: DigestCheckup): number | null {
  if (checkup.burnoutScore !== null && checkup.burnoutScore !== undefined) {
    return checkup.burnoutScore;
  }
  const answers = {
    exhaustion: checkup.burnoutExhaustion,
    distance: checkup.burnoutDistance,
    cognitive: checkup.burnoutCognitive,
    emotional: checkup.burnoutEmotional,
  };
  // ответы BAT-4 необязательны: без полного набора score не считаем
  if (
    Object.values(answers).some(
      (value) => value === null || value === undefined,
    )
  ) {
    return null;
  }
  return calculateBurnoutScore({
    exhaustion: answers.exhaustion as number,
    distance: answers.distance as number,
    cognitive: answers.cognitive as number,
    emotional: answers.emotional as number,
  });
}

type AggregatedLoad = DigestMuscleLoad;

function aggregateLoadsByGroup(loads: DigestMuscleLoad[]): AggregatedLoad[] {
  const acc = new Map<number, AggregatedLoad>();
  for (const load of loads) {
    const existing = acc.get(load.muscleGroupId);
    if (!existing) {
      acc.set(load.muscleGroupId, { ...load });
      continue;
    }
    existing.plannedLoad += load.plannedLoad;
    existing.executedLoad += load.executedLoad;
    existing.agonyCnt += load.agonyCnt;
  }
  return Array.from(acc.values());
}

function emptyIntensityMap(): Record<SorenessIntensity, number> {
  return {
    [SorenessIntensity.NONE]: 0,
    [SorenessIntensity.LIGHT]: 0,
    [SorenessIntensity.MODERATE]: 0,
    [SorenessIntensity.SEVERE]: 0,
  };
}

/**
 * Собрать payload недели. Все агрегации — по уже загруженным данным,
 * сортировка групп мышц делегирована `computeMuscleLoadBreakdown`.
 */
export function buildWeeklyDigestPayload(
  input: DigestInput,
): WeeklyDigestPayload {
  const {
    trainings,
    loads,
    checkups,
    records,
    soreness,
    now = new Date(),
    topGroupsLimit = DEFAULT_TOP_GROUPS,
    recordsLimit = DEFAULT_RECORDS_LIMIT,
  } = input;
  const { weekStart, weekEnd } = getWeekBorders(input.weekStart);

  const statuses = { planned: 0, active: 0, done: 0, missed: 0 };
  const signatures = new Set<string>();
  for (const training of trainings) {
    statuses[resolveTrainingStatus(training, now)] += 1;
    if (training.muscleSignature) signatures.add(training.muscleSignature);
  }

  const volume = sumTrainingVolume(trainings.flatMap((t) => t.exercises));

  const plannedDifficulty = round4(
    trainings.reduce((sum, t) => sum + (t.difficultyScore || 0), 0),
  );
  const executedDifficulty = round4(
    trainings.reduce((sum, t) => sum + (t.executedDifficultyScore || 0), 0),
  );

  const aggregated = aggregateLoadsByGroup(loads);
  // если фактической нагрузки нет — показываем плановую, а не счётчик упражнений
  const hasExecuted = aggregated.some((load) => load.executedLoad > 0);
  const breakdown = computeMuscleLoadBreakdown(aggregated, {
    executed: hasExecuted,
    limit: topGroupsLimit,
  });
  const byTitle = new Map(aggregated.map((load) => [load.title, load]));
  const toGroup = (segment: MuscleLoadSegment): DigestMuscleGroup => {
    const source = byTitle.get(segment.title);
    return {
      muscleGroupId: source?.muscleGroupId ?? 0,
      title: segment.title,
      plannedLoad: round4(source?.plannedLoad ?? 0),
      executedLoad: round4(source?.executedLoad ?? 0),
      share: round2(segment.share),
    };
  };

  const burnoutScores = checkups
    .map(resolveBurnoutScore)
    .filter((score): score is number => score !== null);
  const avgBurnoutScore = average(burnoutScores);
  const avgField = (
    pick: (checkup: DigestCheckup) => number,
  ): number | null => {
    const avg = average(checkups.map(pick));
    return avg === null ? null : round2(avg);
  };
  const flagShare = (
    pick: (checkup: DigestCheckup) => boolean | null,
  ): number | null => {
    const share = shareOfFlags(checkups.map(pick));
    return share === null ? null : round2(share);
  };

  const recordItems: DigestRecordItem[] = records
    .slice(0, recordsLimit)
    .map((record) => ({
      id: record.id,
      actionId: record.actionId,
      actionTitle: record.actionTitle ?? null,
      purpose: record.purpose,
      type: record.type,
      isAllTime: record.isAllTime,
      value: record.value,
      reps: record.reps,
      trainingId: record.trainingId,
      achievedAt: record.achievedAt.toISOString(),
      previousValue: record.previousValue,
      delta:
        record.previousValue === null || record.previousValue === undefined
          ? null
          : round4(record.value - record.previousValue),
    }));

  const byIntensity = emptyIntensityMap();
  let sorenessEntries = 0;
  for (const item of soreness) {
    for (const entry of item.entries) {
      byIntensity[entry.intensity] += 1;
      sorenessEntries += 1;
    }
  }

  return {
    weekStart: weekStart.toISOString(),
    weekEnd: weekEnd.toISOString(),
    trainings: {
      total: trainings.length,
      planned: statuses.planned,
      active: statuses.active,
      done: statuses.done,
      missed: statuses.missed,
      signatures: Array.from(signatures),
    },
    volume: {
      tonnageKg: round4(volume.tonnageKg),
      reps: volume.reps,
      formatted: formatTonnage(volume.tonnageKg),
    },
    difficulty: {
      planned: plannedDifficulty,
      executed: executedDifficulty,
      executedShare:
        plannedDifficulty > 0
          ? round2((executedDifficulty / plannedDifficulty) * 100)
          : null,
    },
    muscleGroups: {
      basis: breakdown.basis,
      top: breakdown.segments.map(toGroup),
      restShare: round2(breakdown.restShare),
      restCnt: breakdown.restCnt,
      total: round4(
        aggregated.reduce(
          (sum, load) =>
            sum +
            Math.max(hasExecuted ? load.executedLoad : load.plannedLoad, 0),
          0,
        ),
      ),
    },
    wellness: {
      checkups: checkups.length,
      avgBurnoutScore:
        avgBurnoutScore === null ? null : round2(avgBurnoutScore),
      burnoutRisk:
        avgBurnoutScore === null ? false : isBurnoutRisk(avgBurnoutScore),
      burnoutThreshold: BURNOUT_THRESHOLD,
      avgSleep: avgField((checkup) => checkup.sleep),
      avgNutrition: avgField((checkup) => checkup.nutrition),
      preWorkoutTakenShare: flagShare((checkup) => checkup.preWorkoutTaken),
      stressPresentShare: flagShare((checkup) => checkup.stressPresent),
    },
    records: {
      total: records.length,
      allTime: records.filter((record) => record.isAllTime).length,
      items: recordItems,
    },
    soreness: {
      trainings: soreness.length,
      entries: sorenessEntries,
      byIntensity,
    },
  };
}
