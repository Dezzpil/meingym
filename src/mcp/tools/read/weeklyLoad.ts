import { z } from "zod";
import { Prisma } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { prisma } from "@/tools/db";
import type { McpAuthContext } from "@/mcp/auth";
import { decimalToNumber, errorResult, jsonResult } from "@/mcp/result";

/**
 * Недельная нагрузка по группам мышц.
 *
 * `SUM(plannedLoad)` и `SUM(executedLoad)` с `GROUP BY muscleGroupId,
 * date_trunc('week', "plannedTo")`. Prisma `groupBy` так не умеет, поэтому
 * используется параметризованный `$queryRaw` с тегированным шаблоном —
 * без подстановки значений в строку запроса.
 */

/** Максимальный период одного запроса, дней: агент не должен вытягивать всю историю. */
const MAX_PERIOD_DAYS = 366;
const DEFAULT_PERIOD_DAYS = 84; // 12 недель

const isoDate = z
  .string()
  .datetime({ offset: true })
  .describe("Дата в ISO 8601, например 2026-10-01T00:00:00Z");

const weeklyLoadShape = {
  from: isoDate
    .optional()
    .describe("Начало периода (включительно); по умолчанию 12 недель назад"),
  to: isoDate
    .optional()
    .describe("Конец периода (включительно); по умолчанию текущий момент"),
  muscleGroupId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Ограничить одной группой мышц"),
};

const weeklyLoadInput = z.object(weeklyLoadShape);

type WeeklyLoadRow = {
  muscleGroupId: number;
  muscleGroupTitle: string;
  weekStart: Date;
  weekEnd: Date;
  plannedLoad: number | string;
  executedLoad: number | string;
  trainings: number | string;
};

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function resolvePeriod(raw: {
  from?: string;
  to?: string;
}): { from: Date; to: Date } | { error: string } {
  const now = new Date();

  const to = raw.to ? parseDate(raw.to) : now;
  if (!to) return { error: "Не удалось разобрать дату `to` — нужен ISO 8601." };

  const from = raw.from
    ? parseDate(raw.from)
    : new Date(to.getTime() - DEFAULT_PERIOD_DAYS * 24 * 60 * 60 * 1000);
  if (!from) {
    return { error: "Не удалось разобрать дату `from` — нужен ISO 8601." };
  }

  if (from.getTime() > to.getTime()) {
    return { error: "Начало периода `from` позже конца `to`." };
  }

  const days = (to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000);
  if (days > MAX_PERIOD_DAYS) {
    return {
      error:
        `Период ${Math.round(days)} дн. больше лимита ${MAX_PERIOD_DAYS} дн. — ` +
        "сузь период, иначе запрос вытянет всю историю.",
    };
  }

  return { from, to };
}

/**
 * Нагрузка по группам мышц × неделя. Неделя считается по `date_trunc('week', ...)`,
 * то есть начинается с понедельника (PostgreSQL), а не с воскресенья.
 */
export function registerWeeklyLoadTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "get_weekly_load",
    {
      title: "Недельная нагрузка",
      description:
        "Нагрузка по группам мышц × неделя: SUM(plannedLoad) и SUM(executedLoad) из TrainingMuscleLoad, " +
        "сгруппированные по группе мышц и date_trunc('week', plannedTo). Неделя начинается с понедельника. " +
        "Период ограничен: по умолчанию 12 недель, максимум 366 дней.",
      inputSchema: weeklyLoadShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw) => {
      const parsed = weeklyLoadInput.safeParse(raw);
      if (!parsed.success) {
        return errorResult(`Некорректный вход: ${parsed.error.message}`);
      }
      const input = parsed.data;

      const period = resolvePeriod(input);
      if ("error" in period) return errorResult(period.error);

      // Фильтр по группе собирается через Prisma.sql, а не конкатенацией строк
      const groupFilter = input.muscleGroupId
        ? Prisma.sql`AND l."muscleGroupId" = ${input.muscleGroupId}`
        : Prisma.empty;

      const rows = await prisma.$queryRaw<WeeklyLoadRow[]>(Prisma.sql`
        SELECT l."muscleGroupId"                              AS "muscleGroupId",
               g."title"                                      AS "muscleGroupTitle",
               date_trunc('week', t."plannedTo")              AS "weekStart",
               date_trunc('week', t."plannedTo") + interval '6 days' AS "weekEnd",
               SUM(l."plannedLoad")::double precision         AS "plannedLoad",
               SUM(l."executedLoad")::double precision        AS "executedLoad",
               COUNT(DISTINCT t.id)::int                      AS "trainings"
        FROM "TrainingMuscleLoad" l
        JOIN "Training" t ON t.id = l."trainingId"
        JOIN "MuscleGroup" g ON g.id = l."muscleGroupId"
        WHERE l."userId" = ${ctx.userId}
          AND t."plannedTo" >= ${period.from}
          AND t."plannedTo" <= ${period.to}
          ${groupFilter}
        GROUP BY l."muscleGroupId", g."title", date_trunc('week', t."plannedTo")
        ORDER BY "weekStart" ASC, l."muscleGroupId" ASC
      `);

      return jsonResult({
        period: { from: period.from, to: period.to },
        weekStartsOn: "monday",
        rows: rows.map((row) => ({
          muscleGroupId: row.muscleGroupId,
          muscleGroupTitle: row.muscleGroupTitle,
          weekStart: new Date(row.weekStart),
          weekEnd: new Date(row.weekEnd),
          plannedLoad: decimalToNumber(row.plannedLoad) ?? 0,
          executedLoad: decimalToNumber(row.executedLoad) ?? 0,
          trainings: decimalToNumber(row.trainings) ?? 0,
        })),
      });
    },
  );
}
