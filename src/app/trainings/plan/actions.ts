"use server";

import moment from "moment";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getCurrentUserId } from "@/tools/auth";
import { prisma } from "@/tools/db";
import { DateFormat } from "@/tools/dates";
import {
  activatePlan,
  archivePlan,
  generatePlanSlots,
  materializePlanSlots,
  updatePlanSlot,
} from "@/core/plan";

export type PlanActionResult = {
  ok: boolean;
  error: string | null;
  /** Итоги и предупреждения действия, которые стоит показать пользователю. */
  messages: string[];
};

const PlanIdField = z
  .number()
  .int()
  .positive("Некорректный идентификатор плана");
const SlotIdField = z
  .number()
  .int()
  .positive("Некорректный идентификатор слота");

const PlanFields = z.object({ planId: PlanIdField });
const SkipSlotFields = z.object({ planId: PlanIdField, slotId: SlotIdField });
const MoveSlotFields = z.object({
  planId: PlanIdField,
  slotId: SlotIdField,
  plannedTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Укажите дату в формате ГГГГ-ММ-ДД"),
  shiftTail: z.boolean().optional(),
});

/**
 * Тексты guard'ов `src/core/plan.ts` — их показываем как есть. Всё остальное
 * (ошибки БД, Prisma) пользователю не нужно.
 */
const KNOWN_PLAN_ERRORS = new Set([
  "План не найден",
  "Слот не найден",
  "Архивный план нельзя менять",
  "Архивный план нельзя активировать",
  "Период плана закрыт — активировать план нельзя",
  "Период плана закрыт — материализация невозможна",
  "Материализовать слоты можно только у активного плана",
  "У пользователя нет набора оборудования по умолчанию",
  "У периода нет опций прогрессии",
  "Слот уже материализован — сначала удали тренировку, потом отмечай пропуск",
  "Слот нельзя перенести в прошлое",
  "Тренировка уже начата — перенос невозможен",
]);

const GENERIC_ERROR = "Не удалось выполнить действие, попробуйте ещё раз";

function fail(error: string): PlanActionResult {
  return { ok: false, error, messages: [] };
}

function invalidInput(error: z.ZodError): PlanActionResult {
  return fail(error.issues[0]?.message ?? "Некорректные данные");
}

function revalidatePlan(): void {
  revalidatePath("/trainings/plan");
  revalidatePath("/trainings");
}

async function guarded(run: () => Promise<string[]>): Promise<PlanActionResult> {
  try {
    const messages = await run();
    revalidatePlan();
    return { ok: true, error: null, messages };
  } catch (e) {
    console.error("Действие с планом не выполнено", e);
    const message = e instanceof Error ? e.message : "";
    return fail(KNOWN_PLAN_ERRORS.has(message) ? message : GENERIC_ERROR);
  }
}

/** Создать тренировки по запланированным слотам активного плана. */
export async function materializePlanSlotsAction(input: {
  planId: number;
}): Promise<PlanActionResult> {
  const parsed = PlanFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  return guarded(async () => {
    const result = await materializePlanSlots(userId, parsed.data.planId);
    return [`Создано тренировок: ${result.created.length}`, ...result.warnings];
  });
}

/** Пересобрать расписание: перезаписываются только слоты со статусом PLANNED. */
export async function generatePlanSlotsAction(input: {
  planId: number;
}): Promise<PlanActionResult> {
  const parsed = PlanFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  return guarded(async () => {
    const { created, warnings } = await generatePlanSlots(
      userId,
      parsed.data.planId,
    );
    return [`Создано слотов: ${created}`, ...warnings];
  });
}

/**
 * Перенос слота на дату. Время слота сохраняется: ядро сдвигает хвост расписания
 * на дельту в днях, поэтому перенос на полночь сдвинул бы всё расписание.
 */
export async function movePlanSlotAction(input: {
  planId: number;
  slotId: number;
  plannedTo: string;
  shiftTail?: boolean;
}): Promise<PlanActionResult> {
  const parsed = MoveSlotFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  const { planId, slotId, shiftTail } = parsed.data;

  const slot = await prisma.planSlot.findFirst({
    where: { id: slotId, Plan: { id: planId, userId } },
    select: { plannedTo: true },
  });
  if (!slot) return fail("Слот не найден");

  const [year, month, day] = parsed.data.plannedTo.split("-").map(Number);
  const plannedTo = new Date(
    Date.UTC(
      year,
      month - 1,
      day,
      slot.plannedTo.getUTCHours(),
      slot.plannedTo.getUTCMinutes(),
      0,
      0,
    ),
  );
  // 31 февраля молча превратилось бы в март — такую дату отклоняем
  if (
    Number.isNaN(plannedTo.getTime()) ||
    plannedTo.getUTCDate() !== day ||
    plannedTo.getUTCMonth() !== month - 1
  ) {
    return fail("Такой даты не существует");
  }

  return guarded(async () => {
    const { warnings } = await updatePlanSlot(userId, planId, slotId, {
      plannedTo,
      shiftTail: shiftTail ?? true,
    });
    return [
      `Слот перенесён на ${moment.utc(plannedTo).format(DateFormat)}`,
      ...warnings,
    ];
  });
}

/** Пометить слот пропущенным: тренировка по нему создаваться не будет. */
export async function skipPlanSlotAction(input: {
  planId: number;
  slotId: number;
}): Promise<PlanActionResult> {
  const parsed = SkipSlotFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  return guarded(async () => {
    const { warnings } = await updatePlanSlot(
      userId,
      parsed.data.planId,
      parsed.data.slotId,
      { status: "SKIPPED" },
    );
    return ["Слот отмечен пропущенным", ...warnings];
  });
}

/** Вернуть пропущенный слот в расписание: по нему снова можно создать тренировку. */
export async function restorePlanSlotAction(input: {
  planId: number;
  slotId: number;
}): Promise<PlanActionResult> {
  const parsed = SkipSlotFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  return guarded(async () => {
    const { warnings } = await updatePlanSlot(
      userId,
      parsed.data.planId,
      parsed.data.slotId,
      { status: "PLANNED" },
    );
    return ["Слот возвращён в расписание", ...warnings];
  });
}

export async function activatePlanAction(input: {
  planId: number;
}): Promise<PlanActionResult> {
  const parsed = PlanFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  return guarded(async () => {
    const { warnings } = await activatePlan(userId, parsed.data.planId);
    return ["План активирован", ...warnings];
  });
}

export async function archivePlanAction(input: {
  planId: number;
}): Promise<PlanActionResult> {
  const parsed = PlanFields.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const userId = await getCurrentUserId();
  return guarded(async () => {
    await archivePlan(userId, parsed.data.planId);
    return ["План отправлен в архив"];
  });
}
