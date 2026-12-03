#!/usr/bin/env node

import { prisma } from "@/tools/db";
import dotenv from "dotenv";

dotenv.config({
  path: ".env.local",
});

// Без --apply скрипт только печатает список и ничего не удаляет.
const apply = process.argv.includes("--apply");

/**
 * Удаляет группы подходов, на которые никто не ссылается: ни одно упражнение,
 * ни одна цель (ActionMass / ActionStrength / ActionLoss) и ни один подход с
 * данными. Такие группы копятся после правок плана и после удаления тренировок.
 *
 * Группу, на которую ссылается `currentApproachGroupId`, удалять нельзя:
 * связь `onDelete: Cascade` снесла бы саму цель.
 */
async function cleanupOrphanApproachGroups() {
  const where = {
    TrainingExercise: { none: {} },
    ActionMass: { none: {} },
    ActionStrength: { none: {} },
    ActionLoss: { none: {} },
    Approaches: { none: { TrainingExerciseExecution: { some: {} } } },
  };

  const orphans = await prisma.approachesGroup.findMany({
    where,
    select: { id: true, actionId: true, userId: true },
    orderBy: { id: "asc" },
  });

  console.log(`Осиротевших групп подходов: ${orphans.length}`);
  for (const group of orphans) {
    console.log(
      `  группа ${group.id} (упражнение ${group.actionId}, пользователь ${group.userId})`,
    );
  }

  if (!apply || orphans.length === 0) {
    if (!apply) {
      console.log("Ничего не удалено: запустите с --apply, чтобы применить");
    }
    return;
  }

  const deleted = await prisma.approachesGroup.deleteMany({
    where: { id: { in: orphans.map((group) => group.id) } },
  });
  console.log(`Удалено групп: ${deleted.count}`);
}

cleanupOrphanApproachGroups()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error("Ошибка при очистке осиротевших групп подходов:", error);
    process.exit(1);
  });
