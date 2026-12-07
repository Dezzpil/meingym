import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorResult } from "@/mcp/result";

/** Дата в ISO 8601; принимаются и даты без времени (`2026-03-31`). */
export const isoDate = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "некорректная дата, нужен ISO 8601 (например, 2026-03-31)",
  });

/**
 * Граница диапазона дат. Для верхней границы дата без времени разворачивается
 * до начала следующих суток, чтобы тренировки этого дня попали в выборку.
 */
export function dateBoundary(value: string, edge: "start" | "end"): Date {
  const date = new Date(value);
  if (edge === "end" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + 1,
    );
  }
  return date;
}

export type ParsedInput<T extends z.ZodTypeAny> =
  | { ok: true; data: z.infer<T> }
  | { ok: false; result: CallToolResult };

/** Разбор входа инструмента: ошибка — в формате MCP, без исключений. */
export function parseInput<T extends z.ZodTypeAny>(
  toolName: string,
  schema: T,
  raw: unknown,
): ParsedInput<T> {
  const parsed = schema.safeParse(raw ?? {});
  if (parsed.success) return { ok: true, data: parsed.data };

  const details = parsed.error.issues
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");

  return {
    ok: false,
    result: errorResult(
      `Некорректные аргументы инструмента «${toolName}»: ${details}`,
    ),
  };
}
