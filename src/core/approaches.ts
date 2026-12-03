import { PrismaTransactionClient } from "@/tools/types";
import type {
  ActionLoss,
  ActionMass,
  ActionStrength,
  ApproachesGroup,
} from "@prisma/client";
import { CurrentPurpose, SetData, SetDataExecuted, SetsStats } from "@/core/types";
import {
  calculateStats,
  findInfoForCalculationStatsForAction,
} from "@/core/stats";
import { ActionRig } from "@prisma/client";

export type ApproachData = SetData & { priority: number; isBoost?: boolean };
export type ApproachExecutedData = SetDataExecuted & { priority: number };

export const ApproachesStrengthDefault: ApproachData[] = [
  { weight: 40, count: 10, priority: 0 },
  { weight: 50, count: 8, priority: 1 },
  { weight: 60, count: 6, priority: 2 },
  { weight: 70, count: 4, priority: 3 },
  { weight: 75, count: 2, priority: 4 },
  { weight: 80, count: 1, priority: 5 },
];

export const ApproachesMassDefault: ApproachData[] = [
  { weight: 35, count: 14, priority: 0 },
  { weight: 37.5, count: 12, priority: 1 },
  { weight: 40, count: 10, priority: 2 },
  { weight: 42.5, count: 8, priority: 3 },
];

export const ApproachesLossDefault: ApproachData[] = [
  { weight: 10, count: 8, priority: 0 },
  { weight: 10, count: 8, priority: 1 },
  { weight: 10, count: 8, priority: 2 },
  { weight: 10, count: 8, priority: 3 },
  { weight: 10, count: 8, priority: 4 },
];

// упражнения «на длительность»: count = секунды, weight = параметр сложности (0 если параметра нет)
export const ApproachesDurationDefault: ApproachData[] = [
  { weight: 0, count: 30, priority: 0 },
  { weight: 0, count: 30, priority: 1 },
  { weight: 0, count: 30, priority: 2 },
];

export async function createApproachGroupWithStats(
  tx: PrismaTransactionClient,
  approaches: ApproachData[],
  stats: SetsStats,
  actionId: number,
  userId: string,
): Promise<ApproachesGroup> {
  return tx.approachesGroup.create({
    data: {
      count: stats.len,
      sum: stats.weightSum,
      mean: stats.weightMean,
      countTotal: stats.countSum,
      countMean: stats.countMean,
      max: stats.weightMax,
      Approaches: approaches.length ? { createMany: { data: approaches } } : undefined,
      actionId,
      userId,
    },
  });
}

export async function createApproachGroup(
  tx: PrismaTransactionClient,
  approaches: ApproachData[],
  actionId: number,
  userId: string,
): Promise<ApproachesGroup> {
  const info = await findInfoForCalculationStatsForAction(actionId, userId, tx);
  const given = approaches.length ? approaches : ApproachesStrengthDefault;
  const stats = calculateStats(
    given,
    info.actionrig,
    info.userweight,
    info.isDurationBased,
  );
  return createApproachGroupWithStats(tx, given, stats, actionId, userId);
}

export async function linkNewApproachGroupToActionByPurpose(
  tx: PrismaTransactionClient,
  purpose: CurrentPurpose,
  actionByPurposeId: number,
  newGroup: ApproachesGroup,
) {
  switch (purpose) {
    case "MASS": {
      await tx.actionMass.update({
        where: { id: actionByPurposeId },
        data: { currentApproachGroupId: newGroup.id },
      });
      console.log(`ActionMass updated with approachGroup ${newGroup.id}`);
      break;
    }
    case "STRENGTH": {
      await tx.actionStrength.update({
        where: { id: actionByPurposeId },
        data: { currentApproachGroupId: newGroup.id },
      });
      console.log(`ActionStrength updated with approachGroup ${newGroup.id}`);
      break;
    }
    case "LOSS": {
      await tx.actionLoss.update({
        where: { id: actionByPurposeId },
        data: { currentApproachGroupId: newGroup.id },
      });
      console.log(`ActionLoss updated with approachGroup ${newGroup.id}`);
      break;
    }
  }
}

export async function createMassInitial(
  userId: string,
  actionId: number,
  actionRig: ActionRig,
  actionBigCount: boolean,
  tx: PrismaTransactionClient,
): Promise<ActionMass> {
  let i = 0;
  const defaults: ApproachData[] = [];
  for (const item of ApproachesMassDefault) {
    const copy: ApproachData = {
      count: item.count,
      weight: item.weight,
      priority: i++,
    };
    if (actionRig === ActionRig.OTHER) copy.weight = 0;
    if (actionBigCount) copy.count *= 2;
    defaults.push(copy);
  }
  const newGroup = await createApproachGroup(tx, defaults, actionId, userId);
  await tx.actionMass.deleteMany({ where: { userId, actionId } });
  return tx.actionMass.create({
    data: {
      actionId,
      userId,
      currentApproachGroupId: newGroup.id,
    },
  });
}

export async function createStrengthInitial(
  userId: string,
  actionId: number,
  tx: PrismaTransactionClient,
): Promise<ActionStrength> {
  const newGroup = await createApproachGroup(
    tx,
    ApproachesStrengthDefault,
    actionId,
    userId,
  );
  await tx.actionStrength.deleteMany({ where: { userId, actionId } });
  return tx.actionStrength.create({
    data: {
      actionId,
      userId,
      currentApproachGroupId: newGroup.id,
    },
  });
}

export async function createLossInitial(
  userId: string,
  actionId: number,
  actionRig: ActionRig,
  actionBigCount: boolean,
  tx: PrismaTransactionClient,
): Promise<ActionMass> {
  let i = 0;
  const defaults: ApproachData[] = [];
  for (const item of ApproachesLossDefault) {
    const copy: ApproachData = {
      count: item.count,
      weight: item.weight,
      priority: i++,
    };
    if (actionRig === ActionRig.OTHER) copy.weight = 0;
    if (actionBigCount) copy.count *= 2;
    defaults.push(copy);
  }
  const newGroup = await createApproachGroup(tx, defaults, actionId, userId);
  await tx.actionLoss.deleteMany({ where: { userId, actionId } });
  return tx.actionLoss.create({
    data: {
      actionId,
      userId,
      currentApproachGroupId: newGroup.id,
    },
  });
}

// упражнения «на длительность»: цель всегда LOSS, поэтому создаём связку ActionLoss.
// count = секунды, weight = параметр сложности; значения по умолчанию не зависят от rig/bigCount.
export async function createDurationInitial(
  userId: string,
  actionId: number,
  tx: PrismaTransactionClient,
): Promise<ActionLoss> {
  const newGroup = await createApproachGroup(
    tx,
    ApproachesDurationDefault,
    actionId,
    userId,
  );
  await tx.actionLoss.deleteMany({ where: { userId, actionId } });
  return tx.actionLoss.create({
    data: {
      actionId,
      userId,
      currentApproachGroupId: newGroup.id,
    },
  });
}
