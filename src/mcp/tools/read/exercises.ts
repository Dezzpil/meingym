import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Prisma } from "@prisma/client";
import { ActionRequire, ActionRig } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/tools/db";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import { decimalToNumber, errorResult, jsonResult } from "@/mcp/result";
import { parseInput } from "@/mcp/input";
import { getSimilarActions } from "@/tools/action";
import { PurposeName } from "@/tools/purposes";

const LIMIT_DEFAULT = 20;
const LIMIT_MAX = 50;

const MUSCLE_ROLES = [
  "agonist",
  "synergist",
  "stabilizer",
  "antagonist",
] as const;

type MuscleRole = (typeof MUSCLE_ROLES)[number];

const searchExercisesShape = {
  query: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Текстовый поиск по названию, псевдониму, альтернативным названиям и поисковой строке упражнения. Каждое слово ищется отдельно.",
    ),
  muscleGroupId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Только упражнения, нагружающие эту группу мышц."),
  muscleId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Только упражнения, нагружающие эту мышцу."),
  role: z
    .enum(MUSCLE_ROLES)
    .optional()
    .describe(
      "В какой роли мышца или группа должна участвовать в упражнении. Без параметра фильтр применяется к агонистам и синергистам.",
    ),
  rig: z
    .array(z.nativeEnum(ActionRig))
    .min(1)
    .optional()
    .describe(
      "Чем выполняется упражнение: BLOCKS — блоки, BARBELL — штанга, DUMBBELL — гантели, KETTLEBELL — гиря, OTHER — собственный вес.",
    ),
  require: z
    .array(z.nativeEnum(ActionRequire))
    .min(1)
    .optional()
    .describe(
      "Что требуется дополнительно: NONE — ничего, UPBAR — турник или брусья, BENCH — скамья, SIMULATOR — тренажёр.",
    ),
  isDurationBased: z
    .boolean()
    .optional()
    .describe(
      "true — упражнения на длительность (бег, планка, вело): вес не учитывается, длительность в секундах. false — обычные силовые упражнения.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIMIT_MAX)
    .default(LIMIT_DEFAULT)
    .describe(
      `Сколько упражнений вернуть (1–${LIMIT_MAX}, по умолчанию ${LIMIT_DEFAULT}). Сортировка по убыванию базовости.`,
    ),
};

const equipmentShape = {
  equipmentId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Один набор оборудования по id. Без параметра вернутся все наборы."),
};

/** Отношение «упражнение ↔ мышца» по роли мышцы. */
function muscleRelationByRole(role: MuscleRole) {
  switch (role) {
    case "agonist":
      return "MusclesAgony" as const;
    case "synergist":
      return "MusclesSynergy" as const;
    case "stabilizer":
      return "MusclesStabilizer" as const;
    case "antagonist":
      return "MusclesAntagonist" as const;
  }
}

const muscleSelect = {
  select: {
    muscleId: true,
    Muscle: {
      select: {
        id: true,
        title: true,
        titleEn: true,
        sizeFactor: true,
        priorityRank: true,
        Group: { select: { id: true, title: true } },
      },
    },
  },
} as const;

export function registerExerciseTools(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerTool(
    "search_exercises",
    {
      title: "Подбор упражнений",
      description:
        "Поиск упражнений в справочнике: фильтры по тексту, группе мышц, мышце и её роли, " +
        "по тому, чем выполняется упражнение (rig), что требуется дополнительно (require) и по типу " +
        "(силовое или на длительность). По каждому упражнению: базовость base (условные единицы: " +
        "0.7 · сумма sizeFactor агонистов + 0.3 · сумма sizeFactor синергистов), роли мышц с их sizeFactor " +
        "и приоритетом, похожие упражнения и текущие группы подходов пользователя по целям " +
        "(вес в кг, повторы; для упражнений на длительность — секунды). " +
        "Сортировка по убыванию базовости, поэтому первые результаты — самые «тяжёлые» движения.",
      inputSchema: searchExercisesShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "search_exercises",
        z.object(searchExercisesShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      const terms = args.query
        ? args.query
            .toLowerCase()
            .split(/\s+/)
            .filter((term) => term.length > 0)
        : [];

      const roles: MuscleRole[] = args.role
        ? [args.role]
        : ["agonist", "synergist"];

      const muscleFilters: Prisma.ActionWhereInput[] = [];
      if (args.muscleId) {
        muscleFilters.push({
          OR: roles.map((role) => ({
            [muscleRelationByRole(role)]: { some: { muscleId: args.muscleId } },
          })),
        });
      }
      if (args.muscleGroupId) {
        muscleFilters.push({
          OR: roles.map((role) => ({
            [muscleRelationByRole(role)]: {
              some: { Muscle: { groupId: args.muscleGroupId } },
            },
          })),
        });
      }

      const where: Prisma.ActionWhereInput = {
        AND: [
          ...terms.map((term) => ({
            OR: [
              { search: { contains: term, mode: "insensitive" as const } },
              { title: { contains: term, mode: "insensitive" as const } },
              { alias: { contains: term, mode: "insensitive" as const } },
              {
                anotherTitles: {
                  contains: term,
                  mode: "insensitive" as const,
                },
              },
            ],
          })),
          ...muscleFilters,
          ...(args.rig ? [{ rig: { in: args.rig } }] : []),
          ...(args.require ? [{ require: { in: args.require } }] : []),
          ...(args.isDurationBased !== undefined
            ? [{ isDurationBased: args.isDurationBased }]
            : []),
        ],
      };

      const actions = await prisma.action.findMany({
        where,
        orderBy: [{ base: "desc" }, { id: "asc" }],
        take: args.limit,
        include: {
          MusclesAgony: muscleSelect,
          MusclesSynergy: muscleSelect,
          MusclesStabilizer: muscleSelect,
          MusclesAntagonist: muscleSelect,
          SimilarTo: {
            select: {
              Action: { select: { id: true, title: true, alias: true } },
            },
          },
          SimilarFrom: {
            select: {
              SimilarAction: { select: { id: true, title: true, alias: true } },
            },
          },
          ActionMass: {
            where: { userId: ctx.userId },
            take: 1,
            select: {
              CurrentApproachGroup: {
                select: {
                  id: true,
                  count: true,
                  sum: true,
                  mean: true,
                  max: true,
                  countTotal: true,
                  countMean: true,
                },
              },
            },
          },
          ActionStrength: {
            where: { userId: ctx.userId },
            take: 1,
            select: {
              CurrentApproachGroup: {
                select: {
                  id: true,
                  count: true,
                  sum: true,
                  mean: true,
                  max: true,
                  countTotal: true,
                  countMean: true,
                },
              },
            },
          },
          ActionLoss: {
            where: { userId: ctx.userId },
            take: 1,
            select: {
              CurrentApproachGroup: {
                select: {
                  id: true,
                  count: true,
                  sum: true,
                  mean: true,
                  max: true,
                  countTotal: true,
                  countMean: true,
                },
              },
            },
          },
        },
      });

      const mapMuscles = (
        links: {
          muscleId: number;
          Muscle: {
            id: number;
            title: string;
            titleEn: string | null;
            sizeFactor: number;
            priorityRank: number;
            Group: { id: number; title: string };
          };
        }[],
      ) =>
        links.map((link) => ({
          muscleId: link.muscleId,
          title: link.Muscle.title,
          titleEn: link.Muscle.titleEn,
          groupId: link.Muscle.Group.id,
          groupTitle: link.Muscle.Group.title,
          sizeFactor: link.Muscle.sizeFactor,
          priorityRank: link.Muscle.priorityRank,
        }));

      const mapGroup = (
        rows: { CurrentApproachGroup: unknown }[],
      ): Record<string, number | string> | null => {
        const group = rows[0]?.CurrentApproachGroup as
          | {
              id: number;
              count: number;
              sum: number;
              mean: number;
              max: number;
              countTotal: number;
              countMean: number;
            }
          | undefined;
        if (!group) return null;
        return {
          approachGroupId: group.id,
          sets: group.count,
          weightSumKg: group.sum,
          weightMeanKg: group.mean,
          weightMaxKg: group.max,
          repsTotal: group.countTotal,
          repsMean: group.countMean,
        };
      };

      return jsonResult({
        meta: {
          returned: actions.length,
          limit: args.limit,
          order: "base desc",
        },
        items: actions.map((action) => ({
          id: action.id,
          title: action.title,
          alias: action.alias,
          anotherTitles: action.anotherTitles,
          desc: action.desc,
          isMarkDownInDesc: action.isMarkDownInDesc,
          base: action.base,
          rig: action.rig,
          require: action.require,
          isDurationBased: action.isDurationBased,
          durationParamLabel: action.durationParamLabel,
          durationParamUnit: action.durationParamUnit,
          bigCount: action.bigCount,
          allowCheating: action.allowCheating,
          oneDumbbell: action.oneDumbbell,
          muscles: {
            agonists: mapMuscles(action.MusclesAgony),
            synergists: mapMuscles(action.MusclesSynergy),
            stabilizers: mapMuscles(action.MusclesStabilizer),
            antagonists: mapMuscles(action.MusclesAntagonist),
          },
          similar: getSimilarActions(action).map((similar) => ({
            id: similar.id,
            title: similar.alias || similar.title,
          })),
          userApproachGroups: {
            STRENGTH: mapGroup(action.ActionStrength),
            MASS: mapGroup(action.ActionMass),
            LOSS: mapGroup(action.ActionLoss),
          },
        })),
      });
    },
  );

  server.registerTool(
    "get_equipment",
    {
      title: "Оборудование и ограничения зала",
      description:
        "Наборы оборудования пользователя: какие веса и снаряды доступны. " +
        "По каждому набору: доступные типы снарядов (rig) с минимальным и максимальным весом и шагом диска " +
        "в килограммах, требуемые приспособления (require) и число тренировок на этом наборе. " +
        "Нужен, чтобы предлагать только выполнимые упражнения и веса: упражнение подходит, если его rig " +
        "есть в наборе, его require есть в наборе, а вес лежит в [minWeight, maxWeight] с шагом step.",
      inputSchema: equipmentShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (raw: unknown) => {
      const parsed = parseInput(
        "get_equipment",
        z.object(equipmentShape),
        raw,
      );
      if (!parsed.ok) return parsed.result;
      const args = parsed.data;

      if (args.equipmentId) {
        const exists = await prisma.equipment.findFirst({
          where: { id: args.equipmentId, userId: ctx.userId },
          select: { id: true },
        });
        if (!exists) {
          return errorResult(`Набор оборудования ${args.equipmentId} не найден`);
        }
      }

      const equipments = await prisma.equipment.findMany({
        where: {
          userId: ctx.userId,
          ...(args.equipmentId ? { id: args.equipmentId } : {}),
        },
        orderBy: [{ isDefault: "desc" }, { id: "asc" }],
        include: {
          Rigs: { orderBy: { type: "asc" } },
          Requires: { orderBy: { type: "asc" } },
          _count: { select: { Trainings: true } },
        },
      });

      return jsonResult({
        meta: {
          returned: equipments.length,
          unit: "кг",
        },
        reference: {
          rigTypes: Object.values(ActionRig),
          requireTypes: Object.values(ActionRequire),
          purposes: PurposeName,
        },
        items: equipments.map((equipment) => ({
          id: equipment.id,
          name: equipment.name,
          isDefault: equipment.isDefault,
          trainingsCount: equipment._count.Trainings,
          rigs: equipment.Rigs.map((rig) => ({
            type: rig.type,
            minWeight: decimalToNumber(rig.minWeight),
            step: decimalToNumber(rig.step),
            maxWeight: decimalToNumber(rig.maxWeight),
          })),
          requires: equipment.Requires.map((require) => require.type),
        })),
      });
    },
  );
}
