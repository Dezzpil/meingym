#!/usr/bin/env node

// Backfill еженедельных дайджестов за N прошлых недель. Идемпотентен: неделя
// пересобирается из исходных данных и перезаписывается через upsert по
// (userId, weekStart), поэтому прогон можно повторять сколько угодно раз.
// По умолчанию только печатает план — запись в БД включается флагом --apply.

import { prisma } from "@/tools/db";
import dotenv from "dotenv";
import { getPreviousWeekBorders, shiftWeeks } from "@/core/digest";
import {
  loadWeeklyDigestPayload,
  upsertWeeklyDigest,
} from "@/jobs/processors/digest";

dotenv.config({
  path: ".env.local",
});

const DEFAULT_WEEKS = 12;

function parseArgs(argv: string[]): { weeks: number; apply: boolean } {
  const apply = argv.includes("--apply");
  const weeksArg = argv.find((arg) => arg.startsWith("--weeks="));
  const parsed = weeksArg ? Number.parseInt(weeksArg.split("=")[1], 10) : NaN;
  const weeks = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_WEEKS;
  return { weeks, apply };
}

async function updateDigests() {
  const { weeks, apply } = parseArgs(process.argv.slice(2));
  const now = new Date();
  const previous = getPreviousWeekBorders(now).weekStart;

  const weekStarts = Array.from({ length: weeks }, (_, index) =>
    shiftWeeks(previous, -index),
  );

  console.log(
    `Backfilling ${weeks} week(s) up to ${weekStarts[0].toISOString()}${
      apply ? "" : " (dry run, добавьте --apply для записи)"
    }`,
  );

  const users = await prisma.training.findMany({
    where: {
      plannedTo: { gte: weekStarts[weekStarts.length - 1], lt: previous },
    },
    distinct: ["userId"],
    select: { userId: true },
    orderBy: { userId: "asc" },
  });

  console.log(`Found ${users.length} user(s) with trainings in the range`);

  if (!apply) {
    for (const weekStart of weekStarts) {
      console.log(`  week ${weekStart.toISOString()}`);
    }
    return;
  }

  let done = 0;
  let failed = 0;

  for (const user of users) {
    for (const weekStart of weekStarts) {
      try {
        const payload = await loadWeeklyDigestPayload(user.userId, weekStart, now);
        await upsertWeeklyDigest(user.userId, weekStart, payload);
        done += 1;
      } catch (error) {
        failed += 1;
        console.error(
          `Digest for user ${user.userId} and week ${weekStart.toISOString()} failed:`,
          error,
        );
      }
    }
    console.log(`Processed user ${user.userId}`);
  }

  console.log(`Built digests: ${done}, failed: ${failed}`);
}

updateDigests()
  .then(() => {
    console.log("Updating weekly digests completed");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Fatal error during updating weekly digests:", error);
    process.exit(1);
  });
