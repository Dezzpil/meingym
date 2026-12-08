import { prisma } from "@/tools/db";
import type { PrismaTransactionClient } from "@/tools/types";
import { recomputeTrainingMuscleStats } from "@/core/trainingMuscles";
import {
  recalculateExerciseDifficulty,
  recalculateTrainingDifficulty,
} from "@/core/difficulty/recalculate";
import { recomputeTrainingMuscleLoad } from "@/core/muscleLoad/recalculate";
import { TrainingTimeAvgScorer } from "@/core/trainingTime/avgScorer";

/** Тот же набор пересчётов, что в веб-экшенах и MCP-инструментах, внутри транзакции. */
export async function recomputeTraining(
  tx: PrismaTransactionClient,
  trainingId: number,
  exerciseIds: number[] = [],
): Promise<number> {
  await recomputeTrainingMuscleStats(trainingId, tx);
  for (const exerciseId of exerciseIds) {
    await recalculateExerciseDifficulty(exerciseId, tx);
  }
  const difficultyScore = await recalculateTrainingDifficulty(trainingId, tx);
  await recomputeTrainingMuscleLoad(trainingId, tx);
  return difficultyScore;
}

export async function ensureWarmUp(trainingId: number): Promise<void> {
  try {
    await prisma.trainingWarmUp.create({ data: { trainingId } });
  } catch {
    // разминка уже есть — уникальное ограничение
  }
}

export async function scoreTrainingTime(trainingId: number): Promise<void> {
  try {
    await new TrainingTimeAvgScorer().score(trainingId);
  } catch (e) {
    console.error("Не удалось оценить время тренировки", trainingId, e);
  }
}
