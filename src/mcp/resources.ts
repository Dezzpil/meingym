import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { prisma } from "@/tools/db";
import { hasScope, type McpAuthContext } from "@/mcp/auth";
import { decimalToNumber } from "@/mcp/result";
import { BURNOUT_THRESHOLD } from "@/core/burnout";
import { MUSCLE_LOAD_ROLE_COEFFS } from "@/core/muscleLoad";
import { ScoreCoefficients } from "@/core/scores";
import { getCurrentTrainingPeriodWithOptions } from "@/core/periods";
import { getSimilarActions } from "@/tools/action";

const EXERCISES_LIST_LIMIT = 200;
const RECENT_USAGE_LIMIT = 5;

function coefficientRow(
  title: string,
  coefficients: Record<string, number>,
): string {
  const parts = Object.entries(coefficients)
    .filter(([, value]) => value !== 0)
    .map(([key, value]) => `${key} ${value > 0 ? "+" : ""}${value}`);
  return `- **${title}**: ${parts.join(", ")}`;
}

/**
 * Справочник метрик: что означает каждое число и по какой формуле оно считается.
 * Собирается из констант ядра, чтобы не расходиться с расчётами приложения.
 */
export function buildGlossary(): string {
  const strength = coefficientRow(
    "STRENGTH (сила)",
    ScoreCoefficients.STRENGTH,
  );
  const mass = coefficientRow("MASS (масса)", ScoreCoefficients.MASS);
  const loss = coefficientRow("LOSS (снижение веса)", ScoreCoefficients.LOSS);

  return `# Глоссарий MeinGym: что означает каждое число

Все даты — ISO 8601. Вес — в килограммах, длительность — в секундах, повторы — в штуках.
Сложность и нагрузка — условные единицы: их нельзя сравнивать между разными пользователями,
но можно сравнивать между тренировками одного пользователя.

## Тренировка (Training)

- **status**: \`planned\` — запланирована, \`active\` — начата, \`done\` — выполнена,
  \`missed\` — пропущена (дата прошла, тренировка не начата).
- **difficultyScore** — плановая сложность: сумма сложностей упражнений.
- **executedDifficultyScore** — сложность по фактическим подъёмам, те же формулы.
  **0 означает «данных о выполнении нет», а не «было легко».**
- **muscleSignature** — sha1-хэш отсортированных id групп мышц-агонистов тренировки.
  Тренировки «про одно и то же» получают одинаковую подпись; \`null\`, если агонистов нет.
- **timeScoreInMins** — оценка времени тренировки в минутах.
- **isCircuit** — круговая тренировка. **noWarmUp** — без разминки.
- **processedAt** — момент, когда тренировка обработана (пересчитаны рекорды и оценки).

## Упражнение в тренировке (TrainingExercise)

- **purpose**: \`STRENGTH\` — сила, \`MASS\` — масса, \`LOSS\` — снижение веса.
  У упражнений на длительность цель всегда \`LOSS\`.
- **подходы плана (Approach)**: \`weight\` — вес в кг, \`count\` — повторы.
  У упражнений на длительность \`count\` — секунды, \`weight\` — параметр сложности
  (скорость, наклон, уровень; подпись в \`durationParamLabel\`).
  \`isBoost\` — усложнённый подход, он не идёт в рекорды.
- **liftedSum** — тоннаж упражнения в кг (Σ вес × повторы по выполненным подходам).
- **liftedMean / liftedMax** — средний и максимальный вес подхода в кг.
- **liftedCountTotal / liftedCountMean** — суммарное и среднее число повторений.
- **rating**: \`EASY\`, \`OK\`, \`HARD\`, \`IMPOSSIBLE\` — оценка упражнения пользователем.
- **difficultyScore** — сложность упражнения = \`Action.base\` × предварительная оценка по плану.

## Оценка упражнения (TrainingExerciseScore)

\`score = Σ ln(x) · coef[purpose]\`, где \`x\` — тоннаж, средний и максимальный вес,
суммарное и среднее число повторений; \`ln\` от нуля и меньше считается нулём.
Коэффициенты по целям (они же лежат в поле \`coefficients\` каждой записи):

${strength}
${mass}
${loss}

Score растёт с ростом веса и объёма. Сравнивать score можно только внутри одного упражнения
и одной цели.

## Базовость упражнения (Action.base)

\`base = 0.7 · Σ sizeFactor агонистов + 0.3 · Σ sizeFactor синергистов\`.
\`sizeFactor\` мышцы — её относительный размер и системная нагрузка (1.0 — большая группа,
0.3 — мелкий стабилизатор). \`priorityRank\` мышцы: 3 — крупная главная цель,
2 — значимая вспомогательная, 1 — мелкие и стабилизаторы.

## Нагрузка по группам мышц (TrainingMuscleLoad)

Доля группы в упражнении = \`Σ(sizeFactor · роль) / Σ по всем группам\` × сложность упражнения.
Роли: агонист ${MUSCLE_LOAD_ROLE_COEFFS.agony}, синергист ${MUSCLE_LOAD_ROLE_COEFFS.synergy},
стабилизаторы не учитываются.

- **plannedLoad** — плановая нагрузка группы; сумма по всем группам равна \`difficultyScore\` тренировки.
- **executedLoad** — фактическая нагрузка; сумма равна \`executedDifficultyScore\`.
  \`0\` означает «данных о выполнении нет».
- **agonyCnt / synergyCnt** — сколько упражнений тренировало группу в роли агониста и синергиста.
- Доли групп в разбивке — проценты от суммы нагрузки.

## Динамика

- **relativeToMean** = \`(d − mean) / mean · 100\`, где \`d\` — плановая сложность тренировки,
  \`mean\` — среднее по остальным тренировкам с той же \`muscleSignature\`. Нужно минимум 3 тренировки нити,
  иначе \`null\`. Значение \`+15\` — на 15% сложнее своего среднего.
- **sparkline** — до 8 последних точек нити, от старой к новой.
- **like-for-like delta** = \`(cur − prev) / prev · 100\` — изменение фактической сложности
  к предыдущей тренировке той же нити, в процентах; \`null\`, если у предыдущей нет данных о выполнении.
- **movingAverage4w** — среднее фактической сложности за последние 4 недели.
- **Окно восстановления** — 72 часа: тренировка на ту же группу раньше этого срока считается конфликтом.

## Личные рекорды (PersonalRecord)

- **MAX_WEIGHT** — максимальный вес одного подхода в кг; \`reps\` — повторы этого подхода
  (учитываются подходы не длиннее 3 повторений).
- **MAX_VOLUME** — тоннаж упражнения в кг; для упражнений на длительность — сумма секунд.
- **isAllTime** — абсолютный рекорд за всё время; \`false\` — лучший результат внутри периода.
- **previousValue** — прежний лучший результат той же связки. \`null\` — «база»,
  первый результат в истории или в периоде; в интерфейсе такие записи не показываются.
- **achievedAt** — дата тренировки (\`Training.completedAt\`).

## Самочувствие (Checkup)

- **sleep, nutrition** — шкала 1–5.
- **preWorkoutTaken, stressPresent** — переключатели: \`true\`/\`false\`, \`null\` — человек не отвечал.
  Старые колонки \`preWorkout\`/\`stress\` (шкала 1–5) остались только в истории и больше не пишутся.
- **burnoutScore** — среднее четырёх ответов BAT-4 (тоже 1–5). Риск выгорания при значении
  **≥ ${BURNOUT_THRESHOLD}**. \`null\`, если скрининг не заполнялся.
- **difficultyChoice**: \`BOOST\` — усложнить, \`NORMAL\` — как обычно, \`EASY\` — облегчить.

## Крепатура (MuscleSoreness)

- **intensity**: \`NONE\` — нет, \`LIGHT\` — слабая, \`MODERATE\` — умеренная, \`SEVERE\` — сильная.
- **daysAfter** — через сколько дней после тренировки заполнена оценка.
- **Недогруженная мышца** — тренировалась минимум в 2 тренировках окна и более чем в половине
  случаев болезненность была \`NONE\` или \`LIGHT\`. Окно — последние завершённые тренировки с оценкой.

## Вес тела и оборудование

- **Weight.value** — вес тела в кг на дату \`createdAt\`.
- **EquipmentRig**: \`type\` — тип снаряда, \`minWeight\`, \`maxWeight\`, \`step\` — шаг диска, всё в кг.
- **EquipmentRequire**: \`type\` — требуемое приспособление (\`NONE\`, \`UPBAR\`, \`BENCH\`, \`SIMULATOR\`).
- Упражнение подходит набору, если его \`rig\` и \`require\` есть в наборе, а вес лежит
  в \`[minWeight, maxWeight]\` с шагом \`step\`.

## Период и прогрессия

- **TrainingPeriod**: \`startDate\`, \`endDate\`, \`isCurrent\`. Периодические рекорды считаются внутри периода.
- **ProgressionStrategySimpleOpts**: \`equipmentStep\` — шаг дисков в кг; \`strengthWeightDelta\`,
  \`massWeightDelta\`, \`lossWeightDelta\` — прибавки веса в кг; \`strengthRepThreshold\` — порог повторов;
  \`*SetsCount\` — число подходов; \`lossCountStep\` / \`lossCountMax\` — шаг и потолок повторов;
  \`durationStepSec\` / \`durationMaxSec\` — шаг и потолок секунд для упражнений на длительность;
  \`resetMultiplier\` — множитель отката при достижении потолка.

## План тренировок (TrainingPlan)

- **План** — цель текстом (\`goalText\`), измеримые таргеты, шаблоны тренировок и расписание слотов
  внутри периода. Статусы: \`DRAFT\` — черновик, \`ACTIVE\` — активен (в периоде один активный план),
  \`ARCHIVED\` — в архиве. План привязан к периоду: когда период закрывается, план уходит в архив.
- **Шаблон (PlanTemplate)** — состав упражнений с целями (\`purpose\`) и порядком (\`priority\`).
  Веса в шаблоне не хранятся: подходы подставляются из прогрессии в момент материализации слота.
- **Слот (PlanSlot)** — конкретная дата тренировки в расписании. Статус слота: \`PLANNED\` — запланирован,
  \`MATERIALIZED\` — из него создана тренировка, \`SKIPPED\` — пропуск по решению пользователя.
  «Выполнено» не хранится: выполненность выводится из связанной тренировки, как и неявный пропуск
  (дата прошла, тренировки нет). \`movedFrom\` — прежняя дата слота после переноса.
- **Таргет (PlanTarget)** — измеримая цель: \`kind\`, \`baselineValue\` (значение на старте плана),
  \`targetValue\`, \`unit\` и \`direction\` (\`UP\` — вырасти, \`DOWN\` — снизить). Виды:
  \`EXERCISE_RESULT\`, \`EXERCISE_SCORE\`, \`BODY_WEIGHT\`, \`ADHERENCE\`, \`MUSCLE_LOAD\`, \`RECORD\`,
  \`TRAINING_COUNT\`.
- **baseline и ожидание**: \`expected\` — линейная интерполяция от baseline к target на текущую неделю плана;
  \`progress\` — доля пути от baseline к target (может выходить за пределы 0…1). Статусы таргета:
  \`achieved\` — цель достигнута, \`ahead\` — впереди графика, \`on_track\` — по графику (отклонение
  в пределах 5% пути), \`behind\` — отстаём, \`no_data\` — факта нет.
- **Сигналы (PlanSignal)** — предупреждения по плану: \`adherence_low\`, \`slots_missed\`, \`slots_moved\`,
  \`targets_behind\`, \`plateau\`, \`recovery_conflicts\`, \`burnout_risk\`, \`underloaded_groups\`,
  \`plan_ending\`. \`severity\`: \`info\`, \`warn\`, \`critical\`. Сигналы только подсказывают: пересмотр
  плана делает агент, решение принимает человек — автоматической адаптации нет.
- **Аудит опций прогрессии (PlanProgressionOptsChange)** — какие опции периода план перезаписал
  при активации (\`before\` / \`after\`).

## Как читать числа

- Ноль в фактической сложности и фактической нагрузке — это отсутствие данных, а не лёгкая тренировка.
- Доли целей и долей нагрузки — проценты, они округляются и могут не давать ровно 100.
- Оценка времени тренировки приблизительная: ML-оценка ненадёжна, ориентируйся на фактическую длительность.
- Корреляция самочувствия и нагрузки не доказывает причинность.
`;
}

export function registerResources(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerResource(
    "profile",
    "meingym://profile",
    {
      title: "Профиль пользователя",
      description:
        "Профиль пользователя: цель, опыт, рост, последний вес тела и наборы оборудования с ограничениями по весам.",
      mimeType: "application/json",
    },
    async (uri) => {
      const [user, info, weight, equipments] = await Promise.all([
        prisma.user.findUnique({
          where: { id: ctx.userId },
          select: { id: true, name: true, email: true, role: true },
        }),
        prisma.userInfo.findFirst({ where: { userId: ctx.userId } }),
        prisma.weight.findFirst({
          where: { userId: ctx.userId },
          orderBy: { createdAt: "desc" },
        }),
        prisma.equipment.findMany({
          where: { userId: ctx.userId },
          include: { Rigs: true, Requires: true },
          orderBy: [{ isDefault: "desc" }, { id: "asc" }],
        }),
      ]);

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                user,
                info,
                lastWeight: weight
                  ? { value: weight.value, createdAt: weight.createdAt }
                  : null,
                equipments: equipments.map((equipment) => ({
                  id: equipment.id,
                  name: equipment.name,
                  isDefault: equipment.isDefault,
                  rigs: equipment.Rigs.map((rig) => ({
                    type: rig.type,
                    minWeight: decimalToNumber(rig.minWeight),
                    step: decimalToNumber(rig.step),
                    maxWeight: decimalToNumber(rig.maxWeight),
                  })),
                  requires: equipment.Requires.map((require) => require.type),
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    "period_current",
    "meingym://period/current",
    {
      title: "Текущий тренировочный период",
      description:
        "Текущий тренировочный период: даты, опции прогрессии и счётчики тренировок периода.",
      mimeType: "application/json",
    },
    async (uri) => {
      const { currentPeriod, progressionOpts } =
        await getCurrentTrainingPeriodWithOptions(ctx.userId);

      const [trainingsTotal, completedTotal] = currentPeriod
        ? await Promise.all([
            prisma.training.count({
              where: { userId: ctx.userId, periodId: currentPeriod.id },
            }),
            prisma.training.count({
              where: {
                userId: ctx.userId,
                periodId: currentPeriod.id,
                completedAt: { not: null },
              },
            }),
          ])
        : [0, 0];

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                period: currentPeriod
                  ? {
                      id: currentPeriod.id,
                      startDate: currentPeriod.startDate,
                      endDate: currentPeriod.endDate,
                      isCurrent: currentPeriod.isCurrent,
                    }
                  : null,
                progressionOpts,
                stats: { trainingsTotal, trainingsCompleted: completedTotal },
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    "glossary",
    "meingym://glossary",
    {
      title: "Глоссарий метрик",
      description:
        "Формулы метрик и объяснение каждого числа: сложность, score, нагрузка по группам, динамика, рекорды, самочувствие, крепатура. Читай перед тем, как интерпретировать данные.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: buildGlossary(),
        },
      ],
    }),
  );

  const exerciseTemplate = new ResourceTemplate(
    "meingym://exercises/{actionId}",
    {
      list: async () => {
        const rows = await prisma.trainingExercise.findMany({
          where: { Training: { userId: ctx.userId } },
          distinct: ["actionId"],
          orderBy: { actionId: "asc" },
          take: EXERCISES_LIST_LIMIT,
          select: {
            actionId: true,
            Action: { select: { title: true, alias: true } },
          },
        });

        return {
          resources: rows.map((row) => ({
            uri: `meingym://exercises/${row.actionId}`,
            name: row.Action.alias || row.Action.title,
            description: `Упражнение «${
              row.Action.alias || row.Action.title
            }»: мышцы по ролям, похожие упражнения, текущие подходы и последние выполнения.`,
            mimeType: "application/json",
          })),
        };
      },
    },
  );

  server.registerResource(
    "exercise",
    exerciseTemplate,
    {
      title: "Карточка упражнения",
      description:
        "Упражнение по id: описание, базовость, снаряд и требования, мышцы по ролям, похожие упражнения, текущие группы подходов пользователя по целям и последние выполнения.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const raw = Array.isArray(variables.actionId)
        ? variables.actionId[0]
        : variables.actionId;
      const actionId = Number(raw);

      if (!Number.isInteger(actionId) || actionId <= 0) {
        throw new Error(`Некорректный id упражнения: ${String(raw)}`);
      }

      const action = await prisma.action.findUnique({
        where: { id: actionId },
        include: {
          MusclesAgony: {
            select: {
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
          },
          MusclesSynergy: {
            select: {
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
          },
          MusclesStabilizer: {
            select: {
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
          },
          MusclesAntagonist: {
            select: {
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
          },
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

      if (!action) {
        throw new Error(`Упражнение ${actionId} не найдено`);
      }

      const recentUsage = await prisma.trainingExercise.findMany({
        where: {
          actionId,
          Training: { userId: ctx.userId },
        },
        orderBy: { Training: { plannedTo: "desc" } },
        take: RECENT_USAGE_LIMIT,
        select: {
          id: true,
          purpose: true,
          rating: true,
          difficultyScore: true,
          liftedSum: true,
          liftedMean: true,
          liftedMax: true,
          liftedCountTotal: true,
          liftedCountMean: true,
          Training: {
            select: {
              id: true,
              plannedTo: true,
              completedAt: true,
              executedDifficultyScore: true,
            },
          },
        },
      });

      const mapMuscles = (
        links: {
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
          muscleId: link.Muscle.id,
          title: link.Muscle.title,
          titleEn: link.Muscle.titleEn,
          groupId: link.Muscle.Group.id,
          groupTitle: link.Muscle.Group.title,
          sizeFactor: link.Muscle.sizeFactor,
          priorityRank: link.Muscle.priorityRank,
        }));

      const mapGroup = (rows: { CurrentApproachGroup: unknown }[]) => {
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

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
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
                recentUsage: recentUsage.map((usage) => ({
                  trainingExerciseId: usage.id,
                  trainingId: usage.Training.id,
                  plannedTo: usage.Training.plannedTo,
                  completedAt: usage.Training.completedAt,
                  purpose: usage.purpose,
                  rating: usage.rating,
                  difficultyScore: usage.difficultyScore,
                  tonnageKg: usage.liftedSum,
                  weightMeanKg: usage.liftedMean,
                  weightMaxKg: usage.liftedMax,
                  repsTotal: usage.liftedCountTotal,
                  repsMean: usage.liftedCountMean,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );
}
