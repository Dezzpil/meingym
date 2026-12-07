import type { Job } from "bull";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/tools/db";
import {
  buildWeeklyDigestPayload,
  getPreviousWeekBorders,
  getWeekBorders,
  type DigestCheckup,
  type DigestMuscleLoad,
  type DigestRecord,
  type DigestSoreness,
  type DigestTraining,
  type WeeklyDigestPayload,
} from "@/core/digest";

export type WeeklyDigestJobData = {
  /** Неделя в ISO; если не задана — берётся прошлая полная неделя. */
  weekStart?: string;
};

/**
 * Загрузить из БД всё, что нужно для дайджеста недели, и собрать payload.
 * Ничего не пишет — переиспользуется воркером, backfill-скриптом и MCP-инструментом.
 */
export async function loadWeeklyDigestPayload(
  userId: string,
  weekStart: Date,
  now: Date = new Date(),
): Promise<WeeklyDigestPayload> {
  const { weekStart: from, weekEnd: to } = getWeekBorders(weekStart);
  const weekRange = { gte: from, lt: to };

  const [trainings, loads, checkups, records, soreness] = await Promise.all([
    prisma.training.findMany({
      where: { userId, plannedTo: weekRange },
      select: {
        id: true,
        plannedTo: true,
        startedAt: true,
        completedAt: true,
        difficultyScore: true,
        executedDifficultyScore: true,
        muscleSignature: true,
        TrainingExercise: {
          select: { liftedSum: true, liftedCountTotal: true },
        },
      },
      orderBy: { plannedTo: "asc" },
    }),
    prisma.trainingMuscleLoad.findMany({
      where: { userId, Training: { plannedTo: weekRange } },
      select: {
        muscleGroupId: true,
        plannedLoad: true,
        executedLoad: true,
        agonyCnt: true,
        MuscleGroup: { select: { title: true } },
      },
    }),
    prisma.checkup.findMany({
      where: { userId, Training: { plannedTo: weekRange } },
      select: {
        sleep: true,
        nutrition: true,
        preWorkoutTaken: true,
        stressPresent: true,
        burnoutExhaustion: true,
        burnoutDistance: true,
        burnoutCognitive: true,
        burnoutEmotional: true,
        burnoutScore: true,
      },
    }),
    prisma.personalRecord.findMany({
      where: { userId, achievedAt: weekRange },
      select: {
        id: true,
        actionId: true,
        purpose: true,
        type: true,
        isAllTime: true,
        value: true,
        reps: true,
        trainingId: true,
        achievedAt: true,
        previousValue: true,
        Action: { select: { title: true } },
      },
      orderBy: { achievedAt: "asc" },
    }),
    prisma.muscleSoreness.findMany({
      where: { userId, Training: { plannedTo: weekRange } },
      select: {
        trainingId: true,
        daysAfter: true,
        Entries: { select: { muscleId: true, intensity: true } },
      },
    }),
  ]);

  return buildWeeklyDigestPayload({
    weekStart: from,
    now,
    trainings: trainings.map(
      (training): DigestTraining => ({
        id: training.id,
        plannedTo: training.plannedTo,
        startedAt: training.startedAt,
        completedAt: training.completedAt,
        difficultyScore: training.difficultyScore,
        executedDifficultyScore: training.executedDifficultyScore,
        muscleSignature: training.muscleSignature,
        exercises: training.TrainingExercise,
      }),
    ),
    loads: loads.map(
      (load): DigestMuscleLoad => ({
        muscleGroupId: load.muscleGroupId,
        title: load.MuscleGroup.title,
        plannedLoad: load.plannedLoad,
        executedLoad: load.executedLoad,
        agonyCnt: load.agonyCnt,
      }),
    ),
    checkups: checkups as DigestCheckup[],
    records: records.map(
      (record): DigestRecord => ({
        id: record.id,
        actionId: record.actionId,
        purpose: record.purpose,
        type: record.type,
        isAllTime: record.isAllTime,
        value: record.value,
        reps: record.reps,
        trainingId: record.trainingId,
        achievedAt: record.achievedAt,
        previousValue: record.previousValue,
        actionTitle: record.Action.title,
      }),
    ),
    soreness: soreness.map(
      (item): DigestSoreness => ({
        trainingId: item.trainingId,
        daysAfter: item.daysAfter,
        entries: item.Entries,
      }),
    ),
  });
}

/** Идемпотентная запись дайджеста: пересобранная неделя просто перезаписывается. */
export async function upsertWeeklyDigest(
  userId: string,
  weekStart: Date,
  payload: WeeklyDigestPayload,
) {
  const { weekStart: from } = getWeekBorders(weekStart);
  const data = payload as unknown as Prisma.InputJsonValue;

  return prisma.weeklyDigest.upsert({
    where: { userId_weekStart: { userId, weekStart: from } },
    update: { payload: data },
    create: { userId, weekStart: from, payload: data },
  });
}

/**
 * Processor еженедельного дайджеста: для каждого пользователя с текущим
 * тренировочным периодом собирает дайджест прошлой недели и делает upsert
 * в `WeeklyDigest` по `(userId, weekStart)`.
 */
export const weeklyDigestProcessor = async (job: Job<WeeklyDigestJobData>) => {
  const now = new Date();
  const requested = job.data?.weekStart ? new Date(job.data.weekStart) : null;
  const weekStart = getWeekBorders(
    requested && !Number.isNaN(requested.getTime())
      ? requested
      : getPreviousWeekBorders(now).weekStart,
  ).weekStart;

  console.log(`Building weekly digests for week ${weekStart.toISOString()}...`);

  try {
    const periods = await prisma.trainingPeriod.findMany({
      where: { isCurrent: true },
      select: { userId: true },
      orderBy: { userId: "asc" },
    });

    console.log(`Found ${periods.length} current training periods`);

    let done = 0;
    let failed = 0;

    for (const period of periods) {
      try {
        const payload = await loadWeeklyDigestPayload(
          period.userId,
          weekStart,
          now,
        );
        await upsertWeeklyDigest(period.userId, weekStart, payload);
        done += 1;
      } catch (error) {
        failed += 1;
        console.error(`Weekly digest for user ${period.userId} failed:`, error);
      }
    }

    return {
      success: true,
      message: `Successfully built ${done} weekly digests for week ${weekStart.toISOString()}`,
      weekStart: weekStart.toISOString(),
      users: periods.length,
      done,
      failed,
    };
  } catch (error) {
    console.error("Error building weekly digests:", error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
};
