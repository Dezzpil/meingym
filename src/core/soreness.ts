import { prisma } from "@/tools/db";
import { getCurrentDayBorders } from "@/tools/dates";
import {
  DEFAULT_UNDERLOADED_WINDOW,
  detectUnderLoadedMuscles,
} from "@/core/detectors/underloaded";

export type TrainingAwaitingSoreness = {
  id: number;
  completedAt: Date;
  daysAfter: number;
  muscles: {
    muscleId: number;
    muscleTitle: string;
    groupTitle: string;
    asAgonyCnt: number;
    asSynerCnt: number;
  }[];
};

export type UnderLoadedMuscle = {
  muscleId: number;
  muscleTitle: string;
  groupTitle: string;
  trainedCount: number;
  lowSorenessCount: number;
};

export type SuggestedExercise = {
  actionId: number;
  actionTitle: string;
  actionAlias: string | null;
  muscleId: number;
};

export async function findTrainingAwaitingSoreness(
  userId: string,
): Promise<TrainingAwaitingSoreness | null> {
  const { gte: todayStart } = getCurrentDayBorders();
  const threeDaysAgo = new Date(
    todayStart.getFullYear(),
    todayStart.getMonth(),
    todayStart.getDate() - 3,
  );
  const oneDayAgo = new Date(
    todayStart.getFullYear(),
    todayStart.getMonth(),
    todayStart.getDate() - 1,
  );

  const training = await prisma.training.findFirst({
    where: {
      userId,
      completedAt: { gte: threeDaysAgo, lt: todayStart },
      MuscleSoreness: null,
    },
    orderBy: { completedAt: "desc" },
    select: {
      id: true,
      completedAt: true,
    },
  });

  if (!training || !training.completedAt) return null;

  const muscleStats = await prisma.trainingMuscleStat.findMany({
    where: {
      trainingId: training.id,
      OR: [{ asAgonyCnt: { gt: 0 } }, { asSynerCnt: { gt: 0 } }],
    },
    include: {
      Muscle: { select: { title: true } },
      MuscleGroup: { select: { title: true } },
    },
    orderBy: [{ asAgonyCnt: "desc" }, { asSynerCnt: "desc" }],
  });

  if (muscleStats.length === 0) return null;

  const completedDate = new Date(
    training.completedAt.getFullYear(),
    training.completedAt.getMonth(),
    training.completedAt.getDate(),
  );
  const daysAfter = Math.round(
    (todayStart.getTime() - completedDate.getTime()) / (24 * 60 * 60 * 1000),
  );

  return {
    id: training.id,
    completedAt: training.completedAt,
    daysAfter,
    muscles: muscleStats.map((s) => ({
      muscleId: s.muscleId,
      muscleTitle: s.Muscle.title,
      groupTitle: s.MuscleGroup.title,
      asAgonyCnt: s.asAgonyCnt,
      asSynerCnt: s.asSynerCnt,
    })),
  };
}

export async function findUnderLoadedMuscles(
  userId: string,
  trainingId: number,
  window: number = DEFAULT_UNDERLOADED_WINDOW,
): Promise<{ muscles: UnderLoadedMuscle[]; exercises: SuggestedExercise[] }> {
  // Последние N завершённых тренировок с болезненностью (текущая исключена)
  const recentTrainings = await prisma.training.findMany({
    where: {
      userId,
      completedAt: { not: null },
      id: { not: trainingId },
      MuscleSoreness: { isNot: null },
    },
    orderBy: { completedAt: "desc" },
    take: Math.max(1, Math.floor(window)),
    include: {
      TrainingMuscleStat: {
        where: { OR: [{ asAgonyCnt: { gt: 0 } }, { asSynerCnt: { gt: 0 } }] },
        include: {
          Muscle: { select: { title: true, Group: { select: { title: true } } } },
        },
      },
      MuscleSoreness: {
        include: {
          Entries: true,
        },
      },
    },
  });

  if (recentTrainings.length === 0) {
    return { muscles: [], exercises: [] };
  }

  // Правило «тренировалась ≥ 2 раз и > 50% случаев болезненность NONE/LIGHT» —
  // чистая функция, окно передаётся параметром
  const underLoaded = detectUnderLoadedMuscles(
    recentTrainings.map((training) => ({
      trainingId: training.id,
      completedAt: training.completedAt,
      stats: training.TrainingMuscleStat.map((stat) => ({
        muscleId: stat.muscleId,
        asAgonyCnt: stat.asAgonyCnt,
        asSynerCnt: stat.asSynerCnt,
        muscleTitle: stat.Muscle.title,
        groupTitle: stat.Muscle.Group.title,
      })),
      soreness:
        training.MuscleSoreness?.Entries.map((entry) => ({
          muscleId: entry.muscleId,
          intensity: entry.intensity,
        })) ?? [],
    })),
    { window },
  );

  if (underLoaded.length === 0) {
    return { muscles: [], exercises: [] };
  }

  // Find exercises that target these muscles as agonists
  const underLoadedMuscleIds = underLoaded.map((m) => m.muscleId);
  const actions = await prisma.action.findMany({
    where: {
      MusclesAgony: {
        some: {
          muscleId: { in: underLoadedMuscleIds },
        },
      },
    },
    select: {
      id: true,
      title: true,
      alias: true,
      MusclesAgony: {
        where: { muscleId: { in: underLoadedMuscleIds } },
        select: { muscleId: true },
      },
    },
    orderBy: { base: "desc" },
    take: 10,
  });

  const exercises: SuggestedExercise[] = actions.flatMap((a) =>
    a.MusclesAgony.map((m) => ({
      actionId: a.id,
      actionTitle: a.title,
      actionAlias: a.alias,
      muscleId: m.muscleId,
    })),
  );

  return { muscles: underLoaded, exercises };
}
