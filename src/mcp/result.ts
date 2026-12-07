import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Prisma } from "@prisma/client";

/** Ответ инструмента: данные в JSON, чтобы агент получал структуру, а не прозу. */
export function jsonResult(data: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

/** Ошибка инструмента: не исключение, чтобы агент видел причину и мог исправиться. */
export function errorResult(message: string): CallToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

/**
 * Prisma отдаёт `Decimal` объектом, который сериализуется строкой.
 * Все числа наружу приводим к number.
 */
export function decimalToNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (value instanceof Prisma.Decimal) return value.toNumber();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
