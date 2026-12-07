import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { prisma } from "@/tools/db";
import type { McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";
import {
  getPreviousWeekBorders,
  getWeekBorders,
  shiftWeeks,
} from "@/core/digest";
import { loadWeeklyDigestPayload } from "@/jobs/processors/digest";

/** Больше недель за один вызов не отдаём: дайджест недели — это уже десятки чисел. */
export const MAX_DIGEST_WEEKS = 8;

const digestInputSchema = z.object({
  weekStart: z
    .string()
    .trim()
    .min(1, "weekStart не может быть пустым")
    .optional()
    .describe(
      "Любая дата нужной недели в ISO (например 2026-12-07). Неделя приводится к понедельнику 00:00.",
    ),
  weeks: z
    .number()
    .int()
    .min(1, "weeks не может быть меньше 1")
    .max(MAX_DIGEST_WEEKS, `weeks не может быть больше ${MAX_DIGEST_WEEKS}`)
    .default(1)
    .describe(
      `Сколько последних завершённых недель вернуть (1–${MAX_DIGEST_WEEKS}), если weekStart не задан.`,
    ),
});

/**
 * Еженедельный дайджест: сохранённая сводка недели из `WeeklyDigest`, а если
 * её ещё нет (воркер не успел или неделя не закрыта) — сборка на лету из БД
 * без записи. Числа и формулы — в ресурсе meingym://glossary.
 */
export function registerDigestTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "get_weekly_digest",
    {
      title: "Еженедельный дайджест",
      description:
        "Сводка недели: сколько тренировок запланировано, выполнено и пропущено, тоннаж, " +
        "плановая и фактическая сложность, топ групп мышц по нагрузке, самочувствие " +
        "(средний burnoutScore и риск выгорания), новые рекорды и болезненность. " +
        "По умолчанию отдаёт последнюю завершённую неделю; сохранённый дайджест берётся из БД, " +
        "а если его нет — собирается на лету и не сохраняется.",
      inputSchema: {
        weekStart: z.string().optional(),
        weeks: z.number().int().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const parsed = digestInputSchema.safeParse(args ?? {});
      if (!parsed.success) {
        return errorResult(
          `Некорректные параметры: ${parsed.error.issues
            .map((issue) => issue.message)
            .join("; ")}`,
        );
      }

      const { weekStart, weeks } = parsed.data;
      const now = new Date();

      let weekStarts: Date[];
      if (weekStart) {
        const date = new Date(weekStart);
        if (Number.isNaN(date.getTime())) {
          return errorResult(`Некорректная дата weekStart: ${weekStart}`);
        }
        weekStarts = [getWeekBorders(date).weekStart];
      } else {
        const previous = getPreviousWeekBorders(now).weekStart;
        weekStarts = Array.from({ length: weeks }, (_, index) =>
          shiftWeeks(previous, -index),
        );
      }

      try {
        const stored = await prisma.weeklyDigest.findMany({
          where: { userId: ctx.userId, weekStart: { in: weekStarts } },
          select: { weekStart: true, payload: true, createdAt: true },
        });
        const byWeek = new Map(
          stored.map((digest) => [digest.weekStart.getTime(), digest]),
        );

        const result: {
          weekStart: string;
          source: "stored" | "computed";
          createdAt: string | null;
          payload: unknown;
        }[] = [];
        for (const start of weekStarts) {
          const found = byWeek.get(start.getTime());
          if (found) {
            result.push({
              weekStart: start.toISOString(),
              source: "stored",
              createdAt: found.createdAt.toISOString(),
              payload: found.payload,
            });
            continue;
          }
          result.push({
            weekStart: start.toISOString(),
            source: "computed",
            createdAt: null,
            payload: await loadWeeklyDigestPayload(ctx.userId, start, now),
          });
        }

        return jsonResult({ weeks: result });
      } catch (error) {
        return errorResult(
          `Не удалось собрать дайджест: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  );
}
