import { prisma } from "@/tools/db";
import type { PlanSlotStatus, PlanStatus } from "@prisma/client";
import { getActivePlan, updatePlanSlot } from "@/core/plan";
import { computePlanReview } from "@/core/planReview";
import type {
  PlanReview,
  PlanReviewSlot,
  PlanReviewTarget,
  PlanSlotState,
} from "@/core/planReview";
import type { PlanSignal } from "@/core/planSignals";

/** Сколько последних изменений опций прогрессии отдаём в мобильный план. */
export const OPTS_CHANGES_LIMIT = 10;

// --- DTO Types ---

export type MobilePlanDTO = {
  id: number;
  periodId: number;
  goalText: string;
  status: PlanStatus;
  durationWeeks: number;
  startDate: string;
  endDate: string;
  trainingsPerWeek: number;
  preferredDays: number[];
  preferredTime: string | null;
};

/** Таргеты не содержат дат — отдаём как есть из ревью плана. */
export type MobilePlanTargetDTO = PlanReviewTarget;

export type MobilePlanSlotDTO = {
  id: number;
  plannedTo: string;
  movedFrom: string | null;
  status: PlanSlotStatus;
  state: PlanSlotState;
  templateId: number | null;
  templateName: string | null;
  trainingId: number | null;
  note: string | null;
};

/** Слот после действия: `state` считается только в ревью, поэтому здесь его нет. */
export type MobilePlanSlotUpdateDTO = Omit<MobilePlanSlotDTO, "state">;

export type MobilePlanOptsChangeDTO = {
  changedAt: string;
  before: unknown;
  after: unknown;
};

export type MobilePlanResponse = {
  plan: MobilePlanDTO | null;
  targets: MobilePlanTargetDTO[];
  slots: MobilePlanSlotDTO[];
  stats: PlanReview["stats"] | null;
  signals: PlanSignal[];
  optsChanges: MobilePlanOptsChangeDTO[];
};

export type MobilePlanSlotActionResponse = {
  slot: MobilePlanSlotUpdateDTO;
  warnings: string[];
};

// --- Errors ---

/**
 * Ошибка домена плана, которую роут обязан отдать пользователю как есть:
 * `status` — HTTP-код, `message` — сообщение для клиента.
 */
export class MobilePlanError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "MobilePlanError";
    this.status = status;
  }
}

/**
 * Guard'ы `updatePlanSlot` бросают обычные `Error` с русским текстом — их нельзя
 * глотать (иначе клиент не поймёт, почему слот не перенёсся), но и нельзя
 * отдавать наружу всё подряд: тексты БД-ошибок пользователю не нужны.
 */
const PLAN_NOT_FOUND_MESSAGES = new Set(["План не найден", "Слот не найден"]);

const PLAN_SLOT_GUARD_MESSAGES = new Set([
  "Слот уже материализован — сначала удали тренировку, потом отмечай пропуск",
  "Слот нельзя перенести в прошлое",
  "Тренировка уже начата — перенос невозможен",
]);

// --- Helpers ---

type PlanWithSlots = Awaited<ReturnType<typeof updatePlanSlot>>["plan"];
type PlanSlotRow = PlanWithSlots["Slots"][number];

function mapReviewSlot(slot: PlanReviewSlot): MobilePlanSlotDTO {
  return {
    id: slot.id,
    plannedTo: slot.plannedTo.toISOString(),
    movedFrom: slot.movedFrom?.toISOString() ?? null,
    status: slot.status,
    state: slot.state,
    templateId: slot.templateId,
    templateName: slot.templateName,
    trainingId: slot.trainingId,
    note: slot.note,
  };
}

function mapSlotRow(slot: PlanSlotRow): MobilePlanSlotUpdateDTO {
  return {
    id: slot.id,
    plannedTo: slot.plannedTo.toISOString(),
    movedFrom: slot.movedFrom?.toISOString() ?? null,
    status: slot.status,
    templateId: slot.templateId,
    templateName: slot.Template?.name ?? null,
    trainingId: slot.trainingId,
    note: slot.note,
  };
}

/** Слот в плане пользователя: чужой слот — это 404, а не ошибка сервера. */
async function findOwnedSlot(userId: string, slotId: number) {
  return prisma.planSlot.findFirst({
    where: { id: slotId, Plan: { userId } },
    select: { id: true, planId: true },
  });
}

async function runUpdatePlanSlot(
  userId: string,
  planId: number,
  slotId: number,
  patch: Parameters<typeof updatePlanSlot>[3],
): Promise<{ slot: MobilePlanSlotUpdateDTO; warnings: string[] }> {
  let plan: PlanWithSlots;
  let warnings: string[];
  try {
    ({ plan, warnings } = await updatePlanSlot(userId, planId, slotId, patch));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (PLAN_NOT_FOUND_MESSAGES.has(message)) {
      throw new MobilePlanError(message, 404);
    }
    if (PLAN_SLOT_GUARD_MESSAGES.has(message)) {
      throw new MobilePlanError(message, 400);
    }
    throw error;
  }

  const slot = plan.Slots.find((item) => item.id === slotId);
  if (!slot) {
    throw new MobilePlanError("Слот не найден", 404);
  }

  return { slot: mapSlotRow(slot), warnings };
}

// --- GET: активный план ---

export async function getPlanForMobile(
  userId: string,
): Promise<MobilePlanResponse> {
  const active = await getActivePlan(userId);
  if (!active) {
    return {
      plan: null,
      targets: [],
      slots: [],
      stats: null,
      signals: [],
      optsChanges: [],
    };
  }

  const review = await computePlanReview(userId, active.id);

  return {
    plan: {
      id: review.plan.id,
      periodId: review.plan.periodId,
      goalText: review.plan.goalText,
      status: review.plan.status,
      durationWeeks: review.plan.durationWeeks,
      startDate: review.plan.startDate.toISOString(),
      endDate: review.plan.endDate.toISOString(),
      trainingsPerWeek: review.plan.trainingsPerWeek,
      preferredDays: review.plan.preferredDays,
      preferredTime: review.plan.preferredTime,
    },
    targets: review.targets,
    slots: review.slots.map(mapReviewSlot),
    stats: review.stats,
    signals: review.signals,
    optsChanges: review.optsChanges
      .slice(0, OPTS_CHANGES_LIMIT)
      .map((change) => ({
        changedAt: change.changedAt.toISOString(),
        before: change.before,
        after: change.after,
      })),
  };
}

// --- POST: действия над слотом ---

export async function skipPlanSlotForMobile(
  userId: string,
  slotId: number,
  note?: string,
): Promise<MobilePlanSlotActionResponse> {
  const owned = await findOwnedSlot(userId, slotId);
  if (!owned) {
    throw new MobilePlanError("Слот не найден", 404);
  }

  return runUpdatePlanSlot(userId, owned.planId, slotId, {
    status: "SKIPPED",
    ...(note === undefined ? {} : { note }),
  });
}

export async function movePlanSlotForMobile(
  userId: string,
  slotId: number,
  plannedTo: Date,
  shiftTail?: boolean,
): Promise<MobilePlanSlotActionResponse> {
  if (!(plannedTo instanceof Date) || isNaN(plannedTo.getTime())) {
    throw new MobilePlanError("plannedTo must be a valid ISO 8601 datetime", 400);
  }

  const owned = await findOwnedSlot(userId, slotId);
  if (!owned) {
    throw new MobilePlanError("Слот не найден", 404);
  }

  return runUpdatePlanSlot(userId, owned.planId, slotId, {
    plannedTo,
    ...(shiftTail === undefined ? {} : { shiftTail }),
  });
}
