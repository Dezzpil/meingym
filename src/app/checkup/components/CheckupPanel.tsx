import { prisma } from "@/tools/db";
import { getCurrentUserId } from "@/tools/auth";
import { CheckupForm } from "@/app/checkup/components/CheckupForm";
import { daysSinceLastTraining } from "@/core/checkup";
import moment from "moment";

type Props = {
  trainingId: number;
  trainingStarted: boolean;
  plannedTo: Date;
};

export async function CheckupPanel({
  trainingId,
  trainingStarted,
  plannedTo,
}: Props) {
  if (trainingStarted) return null;

  // Анкета показывается только в день самой тренировки
  if (!moment(plannedTo).isSame(moment(), "day")) return null;

  const userId = await getCurrentUserId();
  const userInfo = await prisma.userInfo.findFirst({
    where: { userId },
    select: { checkupsEnabled: true },
  });

  if (!userInfo?.checkupsEnabled) return null;

  const existingCheckup = await prisma.checkup.findUnique({
    where: { trainingId },
  });

  if (existingCheckup) return null;

  const lastTraining = await prisma.training.findFirst({
    where: { userId, completedAt: { not: null }, id: { not: trainingId } },
    orderBy: { completedAt: "desc" },
    select: { completedAt: true },
  });

  return (
    <CheckupForm
      trainingId={trainingId}
      daysSinceLastTraining={daysSinceLastTraining([lastTraining?.completedAt])}
    />
  );
}
