#!/usr/bin/env node

import { prisma } from "@/tools/db";
import dotenv from "dotenv";
import { cloneApproachGroup } from "@/core/approachGroups";

dotenv.config({
  path: ".env.local",
});

// Без --apply скрипт только печатает план и ничего не пишет в БД.
const apply = process.argv.includes("--apply");

/**
 * Разводит общие группы подходов: если на одну группу ссылается несколько
 * упражнений разных тренировок, каждое кроме одного получает собственный снимок.
 * Одно упражнение остаётся на исходной группе — так сохраняется указатель
 * `currentApproachGroupId`, если он на неё ссылался.
 *
 * Заготовки подходов (ничего не поднято) у перенесённых упражнений удаляются,
 * чтобы страница выполнения собрала их из новой группы. Подходы с данными не
 * трогаются.
 */
async function splitSharedApproachGroups() {
  const groups = await prisma.approachesGroup.findMany({
    where: { TrainingExercise: { some: {} } },
    select: { id: true, _count: { select: { TrainingExercise: true } } },
  });

  const shared = groups.filter((group) => group._count.TrainingExercise > 1);
  console.log(`Общих групп подходов: ${shared.length}`);
  if (shared.length === 0) return;

  let cloned = 0;

  for (const group of shared) {
    const exercises = await prisma.trainingExercise.findMany({
      where: { approachGroupId: group.id },
      select: {
        id: true,
        trainingId: true,
        Training: { select: { startedAt: true, completedAt: true } },
      },
      orderBy: { id: "asc" },
    });

    // историю оставляем на исходной группе: у начатой или завершённой тренировки
    // план уже не редактируется, поэтому снимок ей не нужен
    const keeper =
      exercises.find((e) => e.Training.startedAt || e.Training.completedAt) ??
      exercises[0];
    const toClone = exercises.filter((e) => e.id !== keeper.id);

    console.log(
      `Группа ${group.id}: упражнений ${exercises.length}, ` +
        `остаётся ${keeper.id}, переносится ${toClone.map((e) => e.id).join(", ")}`,
    );

    if (!apply) continue;

    for (const exercise of toClone) {
      await prisma.$transaction(async (tx) => {
        const source = await tx.approachesGroup.findUniqueOrThrow({
          where: { id: group.id },
          include: { Approaches: { orderBy: { priority: "asc" } } },
        });
        const clone = await cloneApproachGroup(tx, source);
        await tx.trainingExercise.update({
          where: { id: exercise.id },
          data: { approachGroupId: clone.id },
        });
        await tx.trainingExerciseExecution.deleteMany({
          where: {
            exerciseId: exercise.id,
            executedAt: null,
            liftedCount: 0,
            liftedWeight: 0,
            isPassed: false,
          },
        });
      });
      cloned += 1;
    }
  }

  console.log(
    apply
      ? `Создано снимков: ${cloned}`
      : "Ничего не записано: запустите с --apply, чтобы применить план",
  );
}

splitSharedApproachGroups()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error("Ошибка при разведении общих групп подходов:", error);
    process.exit(1);
  });
