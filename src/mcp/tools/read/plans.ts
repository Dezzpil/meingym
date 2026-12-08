import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";
import { parseInput } from "@/mcp/input";
import { getActivePlan, listPlans, loadPlan } from "@/core/plan";
import { computePlanReview, previewPlan } from "@/core/planReview";

/**
 * Инструменты чтения плана тренировок: список планов, полная карточка, симуляция
 * без записи и сверка с фактом. Сами инструменты в БД не пишут; архивирование
 * планов закрытых периодов делает сервисный слой (`src/core/plan.ts`).
 */

/** Порядок работы с планом — один и тот же во всех описаниях инструментов. */
export const PLAN_WORKFLOW =
  "create_plan → set_plan_templates → generate_plan_slots → " +
  "preview_plan → activate_plan → materialize_plan_slots";

export const PLAN_REVIEW_HINT =
  "review_plan вызывается для сверки плана с фактом и предложения пересмотра: " +
  "пересмотр делает агент, решение принимает человек — автоматической адаптации нет.";

export type PlanWithDetails = Awaited<ReturnType<typeof loadPlan>>;

function fail(e: unknown) {
  return errorResult(e instanceof Error ? e.message : String(e));
}

/** Карточка плана в виде, пригодном для агента: без служебных полей Prisma. */
export function serializePlan(plan: PlanWithDetails) {
  return {
    id: plan.id,
    periodId: plan.periodId,
    status: plan.status,
    goalText: plan.goalText,
    durationWeeks: plan.durationWeeks,
    startDate: plan.startDate,
    endDate: plan.endDate,
    trainingsPerWeek: plan.trainingsPerWeek,
    preferredDays: plan.preferredDays,
    preferredTime: plan.preferredTime,
    progressionOpts: plan.progressionOpts,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    counts: {
      targets: plan.Targets.length,
      templates: plan.Templates.length,
      slots: plan.Slots.length,
    },
    targets: plan.Targets.map((target) => ({
      id: target.id,
      kind: target.kind,
      actionId: target.actionId,
      purpose: target.purpose,
      muscleGroupId: target.muscleGroupId,
      recordType: target.recordType,
      baselineValue: target.baselineValue,
      targetValue: target.targetValue,
      unit: target.unit,
      direction: target.direction,
    })),
    templates: plan.Templates.map((template) => ({
      id: template.id,
      name: template.name,
      focus: template.focus,
      exercises: template.Exercises.map((exercise) => ({
        id: exercise.id,
        actionId: exercise.actionId,
        actionTitle: exercise.Action.alias || exercise.Action.title,
        purpose: exercise.purpose,
        priority: exercise.priority,
      })),
    })),
    slots: plan.Slots.map((slot) => ({
      id: slot.id,
      plannedTo: slot.plannedTo,
      movedFrom: slot.movedFrom,
      status: slot.status,
      templateId: slot.templateId,
      templateName: slot.Template?.name ?? null,
      trainingId: slot.trainingId,
      training: slot.Training
        ? {
            id: slot.Training.id,
            plannedTo: slot.Training.plannedTo,
            startedAt: slot.Training.startedAt,
            completedAt: slot.Training.completedAt,
          }
        : null,
      note: slot.note,
    })),
    optsChanges: plan.OptsChanges.map((change) => ({
      changedAt: change.changedAt,
      before: change.before,
      after: change.after,
    })),
  };
}

const planIdShape = {
  planId: z
    .number()
    .int()
    .positive()
    .describe("id плана тренировок (берётся из list_plans)."),
};

const getPlanShape = {
  planId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "id плана. Если не задан — берётся активный план пользователя.",
    ),
};

export function registerPlanReadTools(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerTool(
    "list_plans",
    {
      title: "Список планов тренировок",
      description:
        "Все планы тренировок пользователя: id, период, статус (DRAFT — черновик, ACTIVE — активен, " +
        "ARCHIVED — в архиве), цель текстом, длительность в неделях, регулярность и счётчики слотов, " +
        "таргетов и шаблонов. Планы закрытых периодов автоматически переводятся в архив. " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const plans = await listPlans(ctx.userId);

        return jsonResult({
          meta: { total: plans.length, order: "status asc, startDate desc" },
          items: plans.map((plan) => ({
            id: plan.id,
            periodId: plan.periodId,
            period: plan.Period,
            status: plan.status,
            goalText: plan.goalText,
            durationWeeks: plan.durationWeeks,
            startDate: plan.startDate,
            endDate: plan.endDate,
            trainingsPerWeek: plan.trainingsPerWeek,
            preferredDays: plan.preferredDays,
            preferredTime: plan.preferredTime,
            counts: {
              slots: plan._count.Slots,
              targets: plan._count.Targets,
              templates: plan._count.Templates,
            },
            createdAt: plan.createdAt,
            updatedAt: plan.updatedAt,
          })),
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_plan",
    {
      title: "Полная карточка плана",
      description:
        "Полная карточка плана тренировок: цель текстом, измеримые таргеты (baseline, цель, единица, " +
        "направление), шаблоны тренировок с упражнениями и целями, слоты расписания со статусами и " +
        "связанными тренировками, а также история изменений опций прогрессии периода при активации. " +
        "Без planId отдаётся активный план. " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: getPlanShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("get_plan", z.object(getPlanShape), raw);
      if (!parsed.ok) return parsed.result;

      try {
        const plan = parsed.data.planId
          ? await loadPlan(ctx.userId, parsed.data.planId)
          : await getActivePlan(ctx.userId);

        if (!plan) {
          return errorResult(
            "Активного плана нет — создай план через create_plan или укажи planId",
          );
        }

        return jsonResult({ plan: serializePlan(plan) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "preview_plan",
    {
      title: "Предпросмотр плана",
      description:
        "Симуляция плана без записи в БД: расписание слотов с шаблонами и упражнениями, плановая " +
        "нагрузка по группам мышц, проблемы с оборудованием, конфликты восстановления, оценка времени " +
        "тренировки и предупреждения. Нужен planId уже созданного плана (черновика). " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: planIdShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("preview_plan", z.object(planIdShape), raw);
      if (!parsed.ok) return parsed.result;

      try {
        const preview = await previewPlan(ctx.userId, parsed.data.planId);
        return jsonResult({ preview });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "review_plan",
    {
      title: "Сверка плана с фактом",
      description:
        "Сверка плана с фактом: прогресс по каждому таргету против линейного ожидания на текущую неделю " +
        "(статусы achieved, ahead, on_track, behind, no_data), состояние каждого слота (done, active, " +
        "planned, missed, skipped), статистика выполнения и переносов, сигналы по плану и история " +
        "изменений опций прогрессии. " +
        `${PLAN_REVIEW_HINT} ` +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: planIdShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput("review_plan", z.object(planIdShape), raw);
      if (!parsed.ok) return parsed.result;

      try {
        const review = await computePlanReview(ctx.userId, parsed.data.planId);
        return jsonResult({ review });
      } catch (e) {
        return fail(e);
      }
    },
  );
}
