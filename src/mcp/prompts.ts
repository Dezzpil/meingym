import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hasScope, type McpAuthContext } from "@/mcp/auth";

const analyzeLastTrainingShape = {
  trainingId: z
    .string()
    .optional()
    .describe(
      "id тренировки. Если не задан, берётся последняя выполненная тренировка.",
    ),
};

const planWeekShape = {
  daysPerWeek: z
    .string()
    .optional()
    .describe("Сколько тренировок в неделю планировать (например, 3)."),
  focus: z
    .string()
    .optional()
    .describe("На чём сосредоточиться: цель, группа мышц или ограничение."),
};

const planPeriodShape = {
  durationWeeks: z
    .string()
    .optional()
    .describe("Длительность плана в неделях: 2, 4, 6 или 8."),
  trainingsPerWeek: z
    .string()
    .optional()
    .describe("Сколько тренировок в неделю: 2, 3 или 4."),
  goal: z
    .string()
    .optional()
    .describe("Цель плана словами пользователя."),
};

const explainPlateauShape = {
  actionId: z
    .string()
    .optional()
    .describe("id упражнения, где подозревается плато."),
  purpose: z
    .string()
    .optional()
    .describe("Цель упражнения: STRENGTH, MASS или LOSS."),
};

const reviewPeriodShape = {
  periodId: z
    .string()
    .optional()
    .describe("id периода. Если не задан, берётся текущий период."),
};

const proposeNextTrainingShape = {
  trainingId: z
    .string()
    .optional()
    .describe(
      "id тренировки, от которой отталкиваться. Если не задан, берётся последняя выполненная.",
    ),
};

const GLOSSARY_HINT =
  "Сначала прочитай ресурс meingym://glossary — там формулы и смысл каждого числа. " +
  "Ноль в фактической сложности и фактической нагрузке означает «данных о выполнении нет», а не «было легко».";

function readArgs<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const parsed = schema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : ({} as z.infer<T>);
}

function userMessage(text: string) {
  return {
    messages: [
      {
        role: "user" as const,
        content: { type: "text" as const, text },
      },
    ],
  };
}

export function registerPrompts(server: McpServer, ctx: McpAuthContext) {
  if (!hasScope(ctx, "read")) return;

  server.registerPrompt(
    "analyze_last_training",
    {
      title: "Разобрать последнюю тренировку",
      description:
        "Пошаговый разбор последней (или заданной) тренировки: что получилось, где план и факт разошлись, что нагружено и как это выглядит на фоне динамики.",
      argsSchema: analyzeLastTrainingShape,
    },
    async (raw: unknown) => {
      const args = readArgs(z.object(analyzeLastTrainingShape), raw);
      const target = args.trainingId
        ? `тренировку с id ${args.trainingId}`
        : "последнюю выполненную тренировку (list_trainings со status=done, limit=1)";

      return userMessage(
        `Разбери ${target} пользователя MeinGym.\n\n` +
          `${GLOSSARY_HINT}\n\n` +
          "Порядок работы:\n" +
          "1. get_training — полная карточка: план и факт по упражнениям, подходы, оценки, рекорды.\n" +
          "2. get_muscle_load с trainingId — нагрузка по группам мышц и доли.\n" +
          "3. get_dynamics с той же muscleSignature — как эта тренировка выглядит на фоне нити.\n" +
          "4. get_wellness и get_soreness — самочувствие и крепатура после неё.\n" +
          "5. get_exercise_history по упражнениям, где план и факт разошлись сильнее всего.\n\n" +
          "Вывод: что выполнено полностью, что не добрано и почему; какие группы перегружены или недогружены; " +
          "есть ли рекорды и насколько тренировка сложнее или легче своей нити (в процентах). " +
          "Не предлагай изменения — только разбор.",
      );
    },
  );

  server.registerPrompt(
    "plan_week",
    {
      title: "Спланировать неделю тренировок",
      description:
        "План недели: сколько тренировок, какие группы и упражнения, с учётом текущего периода, оборудования и восстановления.",
      argsSchema: planWeekShape,
    },
    async (raw: unknown) => {
      const args = readArgs(z.object(planWeekShape), raw);
      const days = args.daysPerWeek
        ? `Тренировок в неделю: ${args.daysPerWeek}.`
        : "Число тренировок в неделю выбери сам, опираясь на историю.";
      const focus = args.focus ? `Фокус: ${args.focus}.` : "";

      return userMessage(
        `Составь план тренировок на неделю для пользователя MeinGym.\n\n` +
          `${GLOSSARY_HINT}\n\n` +
          `${days} ${focus}\n\n` +
          "Порядок работы:\n" +
          "1. get_profile — цель, опыт, вес тела.\n" +
          "2. get_current_period — период и опции прогрессии.\n" +
          "3. list_trainings за последние недели — что уже делалось и с какой частотой.\n" +
          "4. get_muscle_load за период — какие группы нагружены, а какие отстают.\n" +
          "5. get_soreness — недогруженные мышцы и крепатура.\n" +
          "6. get_equipment — что реально доступно в зале.\n" +
          "7. search_exercises — подбор упражнений под группы и оборудование.\n\n" +
          "Вывод: расписание по дням, для каждой тренировки — группы мышц, упражнения и ориентир по подходам " +
          "и весам. Проверь, что упражнения подходят набору оборудования, а веса лежат в допустимых пределах " +
          "с шагом диска. Не записывай тренировки — только план.",
      );
    },
  );

  server.registerPrompt(
    "plan_period",
    {
      title: "Составить план тренировок на период",
      description:
        "Сценарий плана на период: цель и измеримые таргеты, шаблоны тренировок, расписание слотов, " +
        "предпросмотр и запись плана после подтверждения человеком.",
      argsSchema: planPeriodShape,
    },
    async (raw: unknown) => {
      const args = readArgs(z.object(planPeriodShape), raw);
      const duration = args.durationWeeks
        ? `Длительность плана: ${args.durationWeeks} нед.`
        : "Длительность выбери сам: 2, 4, 6 или 8 недель.";
      const regularity = args.trainingsPerWeek
        ? `Тренировок в неделю: ${args.trainingsPerWeek}.`
        : "Число тренировок в неделю выбери сам (2, 3 или 4), опираясь на историю.";
      const goal = args.goal ? `Цель пользователя: ${args.goal}.` : "";

      return userMessage(
        `Составь план тренировок на период для пользователя MeinGym.\n\n` +
          `${GLOSSARY_HINT}\n\n` +
          `${duration} ${regularity} ${goal}\n\n` +
          "Порядок работы:\n" +
          "1. get_profile — цель, опыт, вес тела.\n" +
          "2. get_current_period — период и опции прогрессии.\n" +
          "3. list_trainings за последние недели — что уже делалось и с какой частотой.\n" +
          "4. get_muscle_load за период — какие группы нагружены, а какие отстают.\n" +
          "5. get_soreness — недогруженные мышцы и крепатура.\n" +
          "6. get_equipment — что реально доступно в зале.\n" +
          "7. search_exercises — подбор упражнений под группы и оборудование.\n\n" +
          "Дальше:\n" +
          "- Сформулируй цель плана текстом и измеримые таргеты: вид цели, упражнение или группа мышц, " +
          "целевое значение и направление (UP или DOWN). Baseline посчитает система.\n" +
          "- Создай черновик через create_plan, задай шаблоны через set_plan_templates и разложи расписание " +
          "через generate_plan_slots.\n" +
          "- Покажи preview_plan: слоты, нагрузка по группам, проблемы с оборудованием, конфликты " +
          "восстановления, оценка времени и предупреждения. Без плана preview_plan не вызвать — " +
          "поэтому сначала черновик, потом симуляция.\n" +
          "- Дождись подтверждения человеком и только после него вызывай activate_plan и " +
          "materialize_plan_slots. До подтверждения ничего не активируй и не материализуй.\n\n" +
          "Вывод: цель, таргеты с числами, расписание по дням и состав тренировок, предупреждения " +
          "предпросмотра и что именно будет записано. В работе со сверкой используй review_plan: " +
          "пересмотр плана предлагаешь ты, решение принимает человек — автоматической адаптации нет.",
      );
    },
  );

  server.registerPrompt(
    "explain_plateau",
    {
      title: "Объяснить плато",
      description:
        "Разбор причины остановки прогресса по упражнению или по тренировкам в целом.",
      argsSchema: explainPlateauShape,
    },
    async (raw: unknown) => {
      const args = readArgs(z.object(explainPlateauShape), raw);
      const target = args.actionId
        ? `по упражнению с id ${args.actionId}${args.purpose ? ` (цель ${args.purpose})` : ""}`
        : "по тренировкам в целом";
      const tool = args.actionId
        ? "get_exercise_history с actionId — динамика score, весов и повторений"
        : "get_dynamics — динамика сложности и сравнение с предыдущими тренировками нити";

      return userMessage(
        `Объясни, почему прогресс остановился ${target}.\n\n` +
          `${GLOSSARY_HINT}\n\n` +
          "Порядок работы:\n" +
          `1. ${tool}.\n` +
          "2. get_records — когда были последние рекорды и насколько они далеко от текущих результатов.\n" +
          "3. get_wellness и get_weight_history — сон, стресс, питание и вес тела за тот же период.\n" +
          "4. list_trainings и get_training — как менялись подходы, веса и повторы в последних тренировках.\n" +
          "5. get_current_period — не сменился ли период и опции прогрессии.\n\n" +
          "Вывод: с какого момента рост остановился (даты и числа), какие гипотезы подтверждаются данными, " +
          "а какие нет. Отделяй факты от предположений и называй, каких данных не хватает.",
      );
    },
  );

  server.registerPrompt(
    "review_period",
    {
      title: "Итоги периода",
      description:
        "Обзор тренировочного периода: выполнено ли задуманное, как менялась сложность, какие рекорды поставлены.",
      argsSchema: reviewPeriodShape,
    },
    async (raw: unknown) => {
      const args = readArgs(z.object(reviewPeriodShape), raw);
      const target = args.periodId
        ? `период с id ${args.periodId}`
        : "текущий период (get_current_period)";

      return userMessage(
        `Подведи итоги: ${target}.\n\n` +
          `${GLOSSARY_HINT}\n\n` +
          "Порядок работы:\n" +
          "1. list_periods и get_current_period — границы периода и опции прогрессии.\n" +
          "2. list_trainings с periodId — все тренировки периода и их статусы.\n" +
          "3. get_dynamics с periodId — линия процесса, скользящее среднее и сравнение «как в прошлый раз».\n" +
          "4. get_muscle_load с periodId — нагрузка по группам за период.\n" +
          "5. get_records — рекорды периода и абсолютные.\n" +
          "6. get_wellness с periodId — самочувствие и риск выгорания.\n\n" +
          "Вывод: сколько тренировок выполнено и пропущено, как менялась сложность (в процентах к среднему), " +
          "какие группы получили нагрузку, а какие отстали, какие рекорды поставлены. " +
          "Заверши выводом, что стоит поменять в следующем периоде.",
      );
    },
  );

  server.registerPrompt(
    "propose_next_training",
    {
      title: "Предложить следующую тренировку",
      description:
        "Предложение следующей тренировки на основе последней: что повторить, что убрать, какие веса и подходы поставить.",
      argsSchema: proposeNextTrainingShape,
    },
    async (raw: unknown) => {
      const args = readArgs(z.object(proposeNextTrainingShape), raw);
      const target = args.trainingId
        ? `тренировки с id ${args.trainingId}`
        : "последней выполненной тренировки (list_trainings со status=done, limit=1)";

      return userMessage(
        `Предложи следующую тренировку на основе ${target}.\n\n` +
          `${GLOSSARY_HINT}\n\n` +
          "Порядок работы:\n" +
          "1. get_training — что было в последней тренировке: упражнения, подходы, веса, оценки.\n" +
          "2. get_exercise_history по каждому упражнению — куда движется результат.\n" +
          "3. get_muscle_load и get_soreness — что нагружено и что недогружено.\n" +
          "4. get_current_period — опции прогрессии: шаг дисков, дельты веса, число подходов.\n" +
          "5. get_equipment — ограничения зала.\n" +
          "6. search_exercises — замена или добавление упражнений под недогруженные группы.\n\n" +
          "Вывод: список упражнений с подходами, весами и повторами (для упражнений на длительность — секунды), " +
          "обоснование каждого изменения и ожидаемая сложность. Проверь веса на соответствие оборудованию. " +
          "Не записывай тренировку — только предложение.",
      );
    },
  );
}
