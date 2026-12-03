"use server";

import { prisma } from "@/tools/db";
import type { Purpose } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { getCurrentUserId } from "@/tools/auth";
import type { ServerActionResult } from "@/tools/types";
import {
  ApproachData,
  createApproachGroup,
  linkNewApproachGroupToActionByPurpose,
} from "@/core/approaches";
import { replaceTrainingApproachGroup } from "@/core/approachGroups";
import {
  calculateStats,
  findInfoForCalculateStatsForApproach,
} from "@/core/stats";
import { TrainingTimeAvgScorer } from "@/core/trainingTime/avgScorer";
import {
  recalculateExerciseDifficulty,
  recalculateTrainingDifficulty,
} from "@/core/difficulty/recalculate";
import { recomputeTrainingMuscleLoad } from "@/core/muscleLoad/recalculate";

/**
 * Правка плана подходов у тренировки. Группа не мутируется: создаётся новая и
 * переподставляется упражнениям, поэтому подходы с данными не могут пропасть
 * каскадом, а соседние тренировки не задеваются.
 */
export async function handleUpdateApproachGroup(
  groupId: number,
  data: Array<ApproachData>,
  trainingId: number,
): Promise<ServerActionResult> {
  const info = await findInfoForCalculateStatsForApproach(groupId);
  if (!info) {
    return { ok: false, error: "Группа подходов не найдена" };
  }
  const stats = calculateStats(
    data,
    info.actionrig,
    info.userweight,
    info.isDurationBased,
  );

  const result = await prisma.$transaction(async (tx) => {
    const replaced = await replaceTrainingApproachGroup(tx, {
      trainingId,
      groupId,
      approaches: data,
      stats,
    });
    if (!replaced.ok) return replaced;

    for (const exerciseId of replaced.exerciseIds) {
      await recalculateExerciseDifficulty(exerciseId, tx);
    }
    await recalculateTrainingDifficulty(trainingId, tx);
    await recomputeTrainingMuscleLoad(trainingId, tx);

    return replaced;
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  new TrainingTimeAvgScorer().score(trainingId).catch((e) => console.log(e));

  revalidatePath(`/trainings/${trainingId}`);
  revalidatePath(`/trainings/${trainingId}/execute`);
  return { ok: true, error: null };
}

export async function handleCreateNewApproachesGroup(
  purpose: Purpose,
  purposeId: number,
  data: Array<ApproachData>,
  actionId: number,
) {
  const userId = await getCurrentUserId();

  await prisma.$transaction(async (tx) => {
    const newGroup = await createApproachGroup(tx, data, actionId, userId);
    await linkNewApproachGroupToActionByPurpose(
      tx,
      purpose,
      purposeId,
      newGroup,
    );
  });

  revalidatePath(`/actions/${actionId}/state`);
}
