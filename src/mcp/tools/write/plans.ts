import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpAuthContext } from "@/mcp/auth";
import { errorResult, jsonResult } from "@/mcp/result";
import { isoDate } from "@/mcp/input";
import { writeTool } from "@/mcp/tools/write";
import {
  PLAN_REVIEW_HINT,
  PLAN_WORKFLOW,
  serializePlan,
} from "@/mcp/tools/read/plans";
import {
  activatePlan,
  archivePlan,
  createPlan,
  generatePlanSlots,
  materializePlanSlots,
  setPlanTemplates,
  updatePlan,
  updatePlanSlot,
} from "@/core/plan";

/**
 * Инструменты записи плана тренировок. Вся бизнес-логика — в `src/core/plan.ts`,
 * здесь только граница: права (scope write), валидация входа и понятная агенту
 * форма ответа. Никакой автоматической адаптации плана: пересмотр предлагает
 * агент по данным `review_plan`, решение принимает человек.
 */

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;

const PurposeEnum = z.enum(["MASS", "STRENGTH", "LOSS"]);

const TargetKindEnum = z.enum([
  "EXERCISE_RESULT",
  "EXERCISE_SCORE",
  "BODY_WEIGHT",
  "ADHERENCE",
  "MUSCLE_LOAD",
  "RECORD",
  "TRAINING_COUNT",
]);

const DirectionEnum = z.enum(["UP", "DOWN"]);

const RecordTypeEnum = z.enum(["MAX_WEIGHT", "MAX_VOLUME"]);

const DurationWeeks = z
  .union([z.literal(2), z.literal(4), z.literal(6), z.literal(8)])
  .describe("Длительность плана в неделях: 2, 4, 6 или 8.");

const TrainingsPerWeek = z
  .union([z.literal(2), z.literal(3), z.literal(4)])
  .describe("Сколько тренировок в неделю: 2, 3 или 4.");

const PreferredTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "удобное время — в формате HH:MM")
  .describe("Удобное время тренировок в формате HH:MM (UTC).");

const PreferredDays = z
  .array(z.number().int().min(1).max(7))
  .max(7)
  .describe(
    "Дни недели по ISO (1 — понедельник, 7 — воскресенье). Если дней меньше, " +
      "чем тренировок в неделю, недостающие добираются равномерно.",
  );

const progressionOpts = z.object({
  equipmentStep: z.number().positive().optional(),
  strengthWorkingSetsCount: z.number().int().min(1).optional(),
  strengthPrepareSetsCount: z.number().int().min(0).optional(),
  strengthWeightDelta: z.number().positive().optional(),
  strengthRepThreshold: z.number().int().min(1).optional(),
  massSetsCount: z.number().int().min(1).optional(),
  massBigCountCoef: z.number().positive().optional(),
  massWeightDelta: z.number().positive().optional(),
  massAddDropSet: z.boolean().optional(),
  lossCountStep: z.number().int().min(1).optional(),
  lossCountMax: z.number().int().min(1).optional(),
  lossWeightDelta: z.number().positive().optional(),
  lossMaxSets: z.number().int().min(1).optional(),
  resetMultiplier: z.number().int().min(1).optional(),
  durationSetsCount: z.number().int().min(1).optional(),
  durationStepSec: z.number().int().min(1).optional(),
  durationMaxSec: z.number().int().min(1).optional(),
  durationParamStep: z.number().positive().optional(),
  durationMaxSets: z.number().int().min(1).optional(),
});

const targetShape = {
  kind: TargetKindEnum.describe(
    "Вид цели: EXERCISE_RESULT и EXERCISE_SCORE — по упражнению, RECORD — рекорд по упражнению, " +
      "MUSCLE_LOAD — нагрузка группы мышц, BODY_WEIGHT — вес тела, ADHERENCE — доля выполнения, " +
      "TRAINING_COUNT — число тренировок.",
  ),
  actionId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("id упражнения; обязателен для EXERCISE_RESULT, EXERCISE_SCORE и RECORD."),
  purpose: PurposeEnum.optional().describe("Цель упражнения, к которой относится таргет."),
  muscleGroupId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("id группы мышц; обязателен для MUSCLE_LOAD."),
  recordType: RecordTypeEnum.optional().describe(
    "Тип рекорда; обязателен для RECORD.",
  ),
  targetValue: z.number().finite().describe("Целевое значение."),
  unit: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe("Единица измерения; по умолчанию берётся из вида цели."),
  direction: DirectionEnum.optional().describe(
    "UP — вырасти до targetValue, DOWN — снизить. По умолчанию UP.",
  ),
};

const templateShape = {
  name: z.string().min(1).max(120).describe("Название шаблона тренировки, уникальное в плане."),
  focus: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("На чём сосредоточен шаблон: группы мышц или задача."),
  exercises: z
    .array(
      z.object({
        actionId: z.number().int().positive().describe("id упражнения (Action.id)."),
        purpose: PurposeEnum.describe("Цель упражнения в тренировке."),
        priority: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Порядок упражнения в шаблоне; по умолчанию — позиция в массиве."),
      }),
    )
    .min(1)
    .describe("Состав шаблона: только упражнения и цели, веса придут из прогрессии."),
};

const CreatePlanArgs = z.object({
  goalText: z
    .string()
    .min(1)
    .max(500)
    .describe("Цель плана словами пользователя."),
  durationWeeks: DurationWeeks,
  trainingsPerWeek: TrainingsPerWeek,
  preferredDays: PreferredDays.optional(),
  preferredTime: PreferredTime.optional(),
  startDate: isoDate
    .optional()
    .describe("Дата старта плана в ISO 8601; по умолчанию — сейчас."),
  newPeriod: z
    .boolean()
    .optional()
    .describe(
      "true — закрыть текущий период и начать новый под план; по умолчанию план ложится в текущий период.",
    ),
  targets: z
    .array(z.object(targetShape))
    .optional()
    .describe("Измеримые цели плана; baseline считается автоматически на дату старта."),
  progressionOpts: progressionOpts
    .optional()
    .describe("Опции прогрессии, которые план применит к периоду при активации."),
});

const UpdatePlanArgs = z.object({
  planId: z.number().int().positive().describe("id плана (берётся из list_plans)."),
  goalText: z.string().min(1).max(500).optional().describe("Новая цель плана."),
  durationWeeks: DurationWeeks.optional(),
  trainingsPerWeek: TrainingsPerWeek.optional(),
  preferredDays: PreferredDays.optional(),
  preferredTime: PreferredTime.nullish().describe(
    "Удобное время HH:MM (UTC); null — убрать.",
  ),
  targets: z
    .array(z.object(targetShape))
    .optional()
    .describe("Полная замена набора таргетов; baseline пересчитывается от старта плана."),
  progressionOpts: progressionOpts
    .nullish()
    .describe("Новые опции прогрессии плана; null — убрать."),
});

const PlanIdArgs = z.object({
  planId: z.number().int().positive().describe("id плана (берётся из list_plans)."),
});

const SetPlanTemplatesArgs = z.object({
  planId: z.number().int().positive().describe("id плана (берётся из list_plans)."),
  templates: z
    .array(z.object(templateShape))
    .min(1)
    .describe("Полный набор шаблонов плана: шаблоны с тем же именем обновляются, остальные удаляются."),
});

const UpdatePlanSlotArgs = z.object({
  planId: z.number().int().positive().describe("id плана (берётся из list_plans)."),
  slotId: z.number().int().positive().describe("id слота (берётся из get_plan)."),
  plannedTo: isoDate.optional().describe("Новая дата слота в ISO 8601; перенос в прошлое запрещён."),
  status: z
    .enum(["PLANNED", "SKIPPED"])
    .optional()
    .describe("PLANNED — вернуть слот в расписание, SKIPPED — отметить пропуск."),
  shiftTail: z
    .boolean()
    .optional()
    .describe(
      "Сдвигать ли следующие запланированные слоты на ту же дельту; по умолчанию true.",
    ),
  note: z.string().max(500).nullish().describe("Комментарий к слоту; null — убрать."),
});

const MaterializePlanSlotsArgs = z.object({
  planId: z.number().int().positive().describe("id активного плана (берётся из list_plans)."),
  from: isoDate
    .optional()
    .describe("Нижняя граница дат слотов, ISO 8601; по умолчанию — сегодня."),
  to: isoDate
    .optional()
    .describe("Верхняя граница дат слотов, ISO 8601; по умолчанию — конец плана."),
});

/** Кросс-поля таргета проверяются на границе: до похода в БД и до сервиса. */
function refineTargets(targets: { kind: string; actionId?: number; muscleGroupId?: number; recordType?: string }[] | undefined, ctx: z.RefinementCtx): void {
  targets?.forEach((target, index) => {
    const needsAction =
      target.kind === "EXERCISE_RESULT" ||
      target.kind === "EXERCISE_SCORE" ||
      target.kind === "RECORD";
    if (needsAction && !target.actionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targets", index, "actionId"],
        message: `Для цели ${target.kind} нужен actionId`,
      });
    }
    if (target.kind === "RECORD" && !target.recordType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targets", index, "recordType"],
        message: "Для цели RECORD нужен recordType",
      });
    }
    if (target.kind === "MUSCLE_LOAD" && !target.muscleGroupId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targets", index, "muscleGroupId"],
        message: "Для цели MUSCLE_LOAD нужен muscleGroupId",
      });
    }
  });
}

const CreatePlanSchema = CreatePlanArgs.superRefine((args, ctx) =>
  refineTargets(args.targets, ctx),
);

const UpdatePlanSchema = UpdatePlanArgs.superRefine((args, ctx) =>
  refineTargets(args.targets, ctx),
);

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function registerPlanWriteTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "create_plan",
    {
      title: "Создать план тренировок",
      description:
        "Создаёт план тренировок на период: цель текстом, длительность, регулярность, удобные дни и " +
        "время, измеримые таргеты и опции прогрессии. План создаётся черновиком (DRAFT) и ничего не " +
        "материализует — тренировок в календаре не появится, пока слоты не материализованы. " +
        "Возвращает план, период и предупреждения. " +
        `Порядок для агента: ${PLAN_WORKFLOW}. ${PLAN_REVIEW_HINT}`,
      inputSchema: CreatePlanArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, CreatePlanSchema, async (args) => {
      const startDate = args.startDate ? parseDate(args.startDate) : undefined;
      if (args.startDate && !startDate) {
        return errorResult("Некорректная дата startDate");
      }

      const { plan, period, warnings } = await createPlan({
        userId: ctx.userId,
        goalText: args.goalText,
        durationWeeks: args.durationWeeks,
        trainingsPerWeek: args.trainingsPerWeek,
        preferredDays: args.preferredDays,
        preferredTime: args.preferredTime ?? null,
        startDate: startDate ?? undefined,
        newPeriod: args.newPeriod,
        targets: args.targets,
        progressionOpts: args.progressionOpts ?? null,
      });

      return jsonResult({
        plan: serializePlan(plan),
        period: {
          id: period.id,
          startDate: period.startDate,
          endDate: period.endDate,
          isCurrent: period.isCurrent,
        },
        warnings,
      });
    }),
  );

  server.registerTool(
    "update_plan",
    {
      title: "Изменить план тренировок",
      description:
        "Меняет цель, длительность, регулярность, удобные дни и время, таргеты и опции прогрессии " +
        "существующего плана. Переданный набор таргетов заменяет прежний целиком, baseline " +
        "пересчитывается от старты плана. Архивный план менять нельзя. " +
        `Порядок для агента: ${PLAN_WORKFLOW}. ${PLAN_REVIEW_HINT}`,
      inputSchema: UpdatePlanArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, UpdatePlanSchema, async (args) => {
      const { planId, ...patch } = args;
      if (Object.values(patch).every((value) => value === undefined)) {
        return errorResult("Не передано ни одного поля для изменения");
      }

      const { plan, warnings } = await updatePlan(ctx.userId, planId, {
        goalText: patch.goalText,
        durationWeeks: patch.durationWeeks,
        trainingsPerWeek: patch.trainingsPerWeek,
        preferredDays: patch.preferredDays,
        preferredTime: patch.preferredTime,
        targets: patch.targets,
        progressionOpts: patch.progressionOpts,
      });

      return jsonResult({ plan: serializePlan(plan), warnings });
    }),
  );

  server.registerTool(
    "activate_plan",
    {
      title: "Активировать план",
      description:
        "Делает план активным: в периоде остаётся один активный план, а опции прогрессии плана " +
        "применяются к периоду с записью в аудит. В предупреждениях видно, какие опции периода " +
        "перезаписаны и какие планы ушли в архив. Активировать можно только план текущего периода. " +
        `Порядок для агента: ${PLAN_WORKFLOW}. ${PLAN_REVIEW_HINT}`,
      inputSchema: PlanIdArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, PlanIdArgs, async (args) => {
      const { plan, warnings } = await activatePlan(ctx.userId, args.planId);
      return jsonResult({ plan: serializePlan(plan), warnings });
    }),
  );

  server.registerTool(
    "archive_plan",
    {
      title: "Отправить план в архив",
      description:
        "Переводит план в архив: он перестаёт быть активным, но остаётся в истории. " +
        "Архивный план нельзя менять и активировать.",
      inputSchema: PlanIdArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, PlanIdArgs, async (args) => {
      const { plan, warnings } = await archivePlan(ctx.userId, args.planId);
      return jsonResult({ plan: serializePlan(plan), warnings });
    }),
  );

  server.registerTool(
    "set_plan_templates",
    {
      title: "Задать шаблоны тренировок плана",
      description:
        "Задаёт шаблоны тренировок плана: название, фокус и состав упражнений с целями. Веса не " +
        "хранятся — подходы подставляются из прогрессии в момент материализации слота. Переданный " +
        "набор заменяет прежний: шаблоны с тем же именем обновляются, остальные удаляются. " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: SetPlanTemplatesArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, SetPlanTemplatesArgs, async (args) => {
      const { plan, warnings } = await setPlanTemplates(
        ctx.userId,
        args.planId,
        args.templates,
      );
      return jsonResult({ plan: serializePlan(plan), warnings });
    }),
  );

  server.registerTool(
    "generate_plan_slots",
    {
      title: "Разложить слоты плана",
      description:
        "Раскладывает слоты расписания на весь период плана по шаблонам, удобным дням и времени. " +
        "Перезаписываются только слоты со статусом PLANNED: материализованные и пропущенные сохраняются. " +
        "Слоты в прошлом не создаются. " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: PlanIdArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, PlanIdArgs, async (args) => {
      const { plan, created, warnings } = await generatePlanSlots(
        ctx.userId,
        args.planId,
      );
      return jsonResult({ plan: serializePlan(plan), createdSlots: created, warnings });
    }),
  );

  server.registerTool(
    "update_plan_slot",
    {
      title: "Изменить слот плана",
      description:
        "Переносит слот на другую дату, отмечает пропуск (SKIPPED) или возвращает слот в расписание " +
        "(PLANNED), пишет комментарий. По умолчанию вместе с перенесённым слотом сдвигается весь " +
        "следующий хвост запланированных слотов (shiftTail). Перенос в прошлое запрещён. " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: UpdatePlanSlotArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, UpdatePlanSlotArgs, async (args) => {
      if (
        args.plannedTo === undefined &&
        args.status === undefined &&
        args.note === undefined
      ) {
        return errorResult("Не передано ни одного поля для изменения");
      }

      let plannedTo: Date | undefined;
      if (args.plannedTo !== undefined) {
        const parsed = parseDate(args.plannedTo);
        if (!parsed) return errorResult("Некорректная дата plannedTo");
        plannedTo = parsed;
      }

      const { plan, warnings } = await updatePlanSlot(
        ctx.userId,
        args.planId,
        args.slotId,
        {
          plannedTo,
          status: args.status,
          shiftTail: args.shiftTail ?? true,
          note: args.note,
        },
      );

      return jsonResult({ plan: serializePlan(plan), warnings });
    }),
  );

  server.registerTool(
    "materialize_plan_slots",
    {
      title: "Создать тренировки из слотов",
      description:
        "Создаёт тренировки из запланированных слотов активного плана в окне дат: состав берётся из " +
        "шаблона слота, подходы — из актуальной прогрессии. Слоты в прошлом и слоты без шаблона с " +
        "упражнениями пропускаются с указанием причины. Работает только с активным планом текущего периода. " +
        `Порядок для агента: ${PLAN_WORKFLOW}.`,
      inputSchema: MaterializePlanSlotsArgs.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    writeTool(ctx, MaterializePlanSlotsArgs, async (args) => {
      const from = args.from ? parseDate(args.from) : undefined;
      if (args.from && !from) return errorResult("Некорректная дата from");
      const to = args.to ? parseDate(args.to) : undefined;
      if (args.to && !to) return errorResult("Некорректная дата to");
      if (from && to && from.getTime() > to.getTime()) {
        return errorResult("Нижняя граница from позже верхней границы to");
      }

      const result = await materializePlanSlots(ctx.userId, args.planId, {
        from: from ?? undefined,
        to: to ?? undefined,
      });

      return jsonResult(result);
    }),
  );
}
