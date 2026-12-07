#!/usr/bin/env node

// Перевод старых шкал 1–5 в переключатели: preWorkout → preWorkoutTaken,
// stress → stressPresent. Порог — 4 и выше считается «да»: «3 = нормально»
// полезного смысла не несло. Идемпотентен: заполняются только пустые флаги,
// поэтому прогон можно повторять, а уже отредактированные вручную ответы не
// перезаписываются. По умолчанию только печатает план — запись включается --apply.
//
// После применения стоит пересобрать дайджесты (`npm run update-digests`):
// в сохранённых payload за прошлые недели ещё лежат avgPreWorkout/avgStress.

import { prisma } from "@/tools/db";
import dotenv from "dotenv";
import { legacyWellbeingToFlag } from "@/core/checkup";

dotenv.config({
  path: ".env.local",
});

type Row = {
  id: number;
  preWorkout: number | null;
  stress: number | null;
  preWorkoutTaken: boolean | null;
  stressPresent: boolean | null;
};

function parseArgs(argv: string[]): { apply: boolean } {
  return { apply: argv.includes("--apply") };
}

function buildPatch(row: Row): {
  preWorkoutTaken?: boolean;
  stressPresent?: boolean;
} {
  const patch: { preWorkoutTaken?: boolean; stressPresent?: boolean } = {};
  if (row.preWorkoutTaken === null && row.preWorkout !== null) {
    patch.preWorkoutTaken = legacyWellbeingToFlag(row.preWorkout);
  }
  if (row.stressPresent === null && row.stress !== null) {
    patch.stressPresent = legacyWellbeingToFlag(row.stress);
  }
  return patch;
}

async function updateCheckupFlags() {
  const { apply } = parseArgs(process.argv.slice(2));

  const rows = await prisma.checkup.findMany({
    where: {
      OR: [
        { preWorkoutTaken: null, preWorkout: { not: null } },
        { stressPresent: null, stress: { not: null } },
      ],
    },
    orderBy: { id: "asc" },
    select: {
      id: true,
      preWorkout: true,
      stress: true,
      preWorkoutTaken: true,
      stressPresent: true,
    },
  });

  const patches = rows
    .map((row) => ({ id: row.id, patch: buildPatch(row) }))
    .filter((entry) => Object.keys(entry.patch).length > 0);

  console.log(
    `Checkups to convert: ${patches.length} of ${rows.length} candidate row(s)` +
      (apply ? "" : " (dry run, добавьте --apply для записи)"),
  );

  for (const entry of patches.slice(0, 20)) {
    console.log(`  #${entry.id} → ${JSON.stringify(entry.patch)}`);
  }
  if (patches.length > 20) console.log(`  … ещё ${patches.length - 20}`);

  if (!apply) return;

  let done = 0;
  let failed = 0;
  for (const entry of patches) {
    try {
      await prisma.checkup.update({
        where: { id: entry.id },
        data: entry.patch,
      });
      done += 1;
    } catch (error) {
      failed += 1;
      console.error(`Checkup #${entry.id} failed:`, error);
    }
  }

  console.log(`Updated: ${done}, failed: ${failed}`);
}

updateCheckupFlags()
  .then(() => {
    console.log("Checkup flags backfill completed");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Fatal error during checkup flags backfill:", error);
    process.exit(1);
  });
