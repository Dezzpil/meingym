import type { Action, Purpose } from "@prisma/client";
import type { SetData, SetDataExecuted } from "@/core/types";
import {
  ProgressionStrategySimple,
  type ProgressionStrategySimpleOptsType,
} from "@/core/progression/strategy/simple";
import { calculateExerciseDifficulty } from "@/core/difficulty";
import { calculateStats } from "@/core/stats";
import { estimateExerciseTimeInMins } from "@/core/trainingTime/estimate";
import {
  buildMuscleSignature,
  distributeExerciseLoad,
  type GroupLoad,
  type LoadMuscle,
} from "@/core/muscleLoad";

/**
 * Симуляция «что будет, если»: чистые обёртки над прогрессией, сложностью,
 * временем и нагрузкой по группам мышц. Ничего не пишет в БД — по тем же
 * формулам, что и реальный пересчёт, агент может прикинуть план заранее.
 */

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/* ------------------------------------------------------------------ */
/* Следующие подходы по прогрессии                                    */
/* ------------------------------------------------------------------ */

export type ProgressionAction = Pick<
  Action,
  "rig" | "bigCount" | "oneDumbbell" | "isDurationBased" | "durationParamLabel"
>;

export type ProgressionStrategyKind = "strength" | "mass" | "loss" | "duration";

export type PlannedSet = SetData & { priority: number; isBoost?: boolean };

export type NextProgressionInput = {
  action: ProgressionAction;
  purpose: Purpose;
  /** План, от которого считаем (подходы с isBoost в прогрессии не участвуют) */
  planned: Array<SetData & { isBoost?: boolean }>;
  /** Фактически выполненные подходы последней тренировки */
  executed: SetData[];
  opts?: Partial<ProgressionStrategySimpleOptsType> | null;
};

export type NextProgressionResult =
  | { ok: true; strategy: ProgressionStrategyKind; sets: PlannedSet[] }
  | { ok: false; error: string };

/**
 * Упражнения «на длительность» прогрессируются отдельным методом и всегда
 * выполняются как LOSS — как в `createExercise` и `processCompletedTrainingCore`.
 */
export function resolveProgressionStrategyKind(
  action: Pick<Action, "isDurationBased">,
  purpose: Purpose,
): ProgressionStrategyKind {
  if (action.isDurationBased) return "duration";
  if (purpose === "STRENGTH") return "strength";
  if (purpose === "MASS") return "mass";
  return "loss";
}

/**
 * Стратегия читает только вес и количество повторений; оценки выполнения
 * (rating/cheating/refusing/burning) в расчёте не участвуют.
 */
function toExecutedSets(sets: SetData[]): SetDataExecuted[] {
  return sets.map((set) => ({
    weight: set.weight,
    count: set.count,
    rating: "OK",
    cheating: "NO",
    refusing: "NO",
    burning: "NO",
  }));
}

/**
 * Следующие подходы по прогрессии от последних выполненных.
 * Пустой результат выполнения — не «нулевая прогрессия», а отсутствие данных:
 * возвращаем ошибку, чтобы агент не принял её за план.
 */
export function simulateNextProgression(
  input: NextProgressionInput,
): NextProgressionResult {
  const executed = input.executed.filter((set) => set.count > 0);
  if (executed.length === 0) {
    return {
      ok: false,
      error: "Нет выполненных подходов — прогрессию считать не от чего",
    };
  }

  const planned = input.planned.filter((set) => !set.isBoost);
  const strategy = new ProgressionStrategySimple(input.action, input.opts ?? null);
  const kind = resolveProgressionStrategyKind(input.action, input.purpose);

  let sets: SetData[];
  try {
    sets = strategy[kind](planned, toExecutedSets(executed));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Не удалось рассчитать прогрессию: ${message}` };
  }

  return {
    ok: true,
    strategy: kind,
    sets: sets.map((set, index) => ({ ...set, priority: index })),
  };
}

/* ------------------------------------------------------------------ */
/* Предпросмотр тренировки                                             */
/* ------------------------------------------------------------------ */

export type PreviewAction = Pick<Action, "base" | "rig" | "isDurationBased">;

export type PreviewExerciseInput = {
  actionId?: number | null;
  title?: string | null;
  action: PreviewAction;
  purpose: Purpose;
  sets: SetData[];
  agony: LoadMuscle[];
  synergy: LoadMuscle[];
};

export type PreviewTrainingInput = {
  exercises: PreviewExerciseInput[];
  /** Последняя запись веса тела; null — записи нет */
  userWeight: number | null;
};

export type PreviewExerciseResult = {
  actionId: number | null;
  title: string | null;
  purpose: Purpose;
  setsCount: number;
  difficultyScore: number;
  timeInMins: number;
  groupLoads: GroupLoad[];
};

export type PreviewTrainingResult =
  | {
      ok: true;
      difficultyScore: number;
      timeScoreInMins: number;
      timeScoreInSecs: number;
      muscleSignature: string | null;
      groupLoads: GroupLoad[];
      exercises: PreviewExerciseResult[];
    }
  | { ok: false; error: string };

/**
 * Предпросмотр тренировки: плановая сложность, оценка времени, нагрузка по
 * группам мышц и подпись «про одно и то же». Выполненной части здесь нет —
 * тренировка ещё не проводилась, поэтому executedLoad = 0.
 */
export function previewTraining(
  input: PreviewTrainingInput,
): PreviewTrainingResult {
  const acc = new Map<number, GroupLoad>();
  const agonistGroups: number[] = [];
  const exercises: PreviewExerciseResult[] = [];
  let difficultyScore = 0;
  let timeScoreInMins = 0;

  for (const exercise of input.exercises) {
    const needsBodyWeight =
      exercise.action.rig === "OTHER" && !exercise.action.isDurationBased;
    if (needsBodyWeight && input.userWeight === null) {
      return {
        ok: false,
        error:
          "Не найдено ни одной записи веса тела — без неё не посчитать статистику подходов для упражнений со своим весом",
      };
    }

    // упражнения «на длительность» всегда выполняются как LOSS
    const purpose: Purpose = exercise.action.isDurationBased
      ? "LOSS"
      : exercise.purpose;

    const stats = calculateStats(
      exercise.sets,
      exercise.action.rig,
      input.userWeight ?? 0,
      exercise.action.isDurationBased,
    );

    // поля группы подходов называются так же, как в createApproachGroupWithStats
    const approachGroup = {
      sum: stats.weightSum,
      mean: stats.weightMean,
      max: stats.weightMax,
      countTotal: stats.countSum,
      countMean: stats.countMean,
    };

    const difficulty = calculateExerciseDifficulty({
      action: exercise.action,
      approachGroup,
      purpose,
    });
    const timeInMins = estimateExerciseTimeInMins(purpose, exercise.sets.length);

    const groupLoads = distributeExerciseLoad({
      planned: difficulty,
      executed: 0,
      agony: exercise.agony,
      synergy: exercise.synergy,
    });

    for (const group of groupLoads) {
      if (group.agonyCnt > 0) agonistGroups.push(group.groupId);
      const existed = acc.get(group.groupId);
      if (!existed) {
        acc.set(group.groupId, { ...group });
        continue;
      }
      existed.planned += group.planned;
      existed.executed += group.executed;
      existed.agonyCnt += group.agonyCnt;
      existed.synergyCnt += group.synergyCnt;
    }

    difficultyScore += difficulty;
    timeScoreInMins += timeInMins;
    exercises.push({
      actionId: exercise.actionId ?? null,
      title: exercise.title ?? null,
      purpose,
      setsCount: exercise.sets.length,
      difficultyScore: round(difficulty),
      timeInMins: round(timeInMins),
      groupLoads: groupLoads.map((group) => ({
        ...group,
        planned: round(group.planned),
        executed: round(group.executed),
      })),
    });
  }

  return {
    ok: true,
    difficultyScore: round(difficultyScore),
    timeScoreInMins: round(timeScoreInMins),
    timeScoreInSecs: round(timeScoreInMins * 60),
    muscleSignature: buildMuscleSignature(agonistGroups),
    groupLoads: Array.from(acc.values()).map((group) => ({
      ...group,
      planned: round(group.planned),
      executed: round(group.executed),
    })),
    exercises,
  };
}
