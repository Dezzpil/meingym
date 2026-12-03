# ТЗ: MCP-сервер поверх MeinGym

Цель — дать внешним агентам (Qoder, Codex и др.) доступ к данным и бизнес-логике приложения, чтобы они могли анализировать тренировки, предлагать подход к тренировкам и строить планы.

## Принятые решения

| Ось | Решение |
|-----|---------|
| Размещение | Роут `src/app/api/mcp/route.ts` внутри Next.js, транспорт MCP Streamable HTTP. Переиспользует `src/core/*`, `src/mobile/*` и Prisma напрямую, один деплой |
| Права | Чтение + запись, с жёсткими guardrails на запись |
| Аутентификация | Отдельный PAT для MCP: новая таблица, заголовок `Authorization: Bearer mgmcp_<token>`, хранение только хэша, отзыв, срок жизни, scope `read` / `write` |
| Сверх | Resources + Prompts, симуляция «что будет, если», детекторы, еженедельный дайджест |
| Зависимость | `@modelcontextprotocol/sdk` (актуальная версия на npm — 1.32.2), `zod` уже есть |

## Таблица метрик и инструментов

| Инструмент / метрика | Формула | Источник | Статус |
|---|---|---|---|
| `get_profile` — профиль, цель, опыт, вес, оборудование | — | `UserInfo`, `Weight`, `Equipment` + `EquipmentRig` / `EquipmentRequire` | Уже хранится |
| `get_current_period`, `list_periods` | — | `getCurrentTrainingPeriodWithOptions`, `getUserTrainingPeriods` | Уже хранится |
| `list_trainings` — статус, план/факт сложности, подпись, время, доли целей, тоннаж, разбивка нагрузки | `resolveTrainingStatus`, `computePurposeShares`, `sumTrainingVolume` (Σ `liftedSum`, Σ `liftedCountTotal`), `computeMuscleLoadBreakdown` | `Training`, `TrainingExercise`, `TrainingMuscleLoad` | Уже хранится |
| `get_training` — полная карточка тренировки | — | `Training` + упражнения, подходы, выполнения, оценки, `TrainingMuscleStat`, `TrainingMuscleLoad`, `Checkup`, `MuscleSoreness`, `TrainingWarmUp`, длительности, рекорды | Уже хранится |
| `get_exercise_history` — динамика score по упражнению и цели | `score = Σ ln(x)·coef[purpose]`; коэффициенты: STRENGTH `max .5, sum .5, countMean −.5`; MASS `mean .5, countMean .25, sum .25, max .1`; LOSS `countTotal .5, countMean .5, max .5` | `TrainingExerciseScore` (в т.ч. `coefficients` в Json) | Уже хранится, в UI не отрисовано |
| `get_records` — рекорды | `MAX_WEIGHT` / `MAX_VOLUME` (для duration — Σ секунд), all-time и периодические, `previousValue` — прежний лучший | `PersonalRecord` | Уже хранится |
| `get_dynamics` — нить «про одно и то же» | `relativeToMean = (d − mean)/mean·100`, нужно ≥ 3 тренировок одной `muscleSignature`; спарклайн — до 8 последних точек; like-for-like `delta = (cur − prev)/prev·100` | `computeBatchDynamics`, `computeLikeForLikeComparisons` | Уже хранится |
| `get_muscle_load` — нагрузка по группам мышц | доля группы = `Σ(sizeFactor·роль) / Σвсех` × сложность упражнения; роли: агонист 0.7, синергист 0.3; сумма `plannedLoad` = `difficultyScore`, сумма `executedLoad` = `executedDifficultyScore` | `TrainingMuscleLoad` (`distributeExerciseLoad`) | Уже хранится |
| `get_wellness` — самочувствие и выгорание | `burnoutScore = среднее 4 ответов BAT-4`, риск при ≥ 3.5 (`BURNOUT_THRESHOLD`); `sleep`, `nutrition`, `preWorkout`, `stress` 1–5 | `Checkup`, `isBurnoutRisk` | Уже хранится |
| `get_soreness` — болезненность, недогруженные мышцы | недогружена: тренировалась ≥ 2 раз и > 50% случаев болезненность `NONE`/`LIGHT` | `findTrainingAwaitingSoreness`, `findUnderLoadedMuscles` | Уже хранится (берёт только 5 последних тренировок — параметризовать) |
| `get_weight_history` | — | `Weight` | Уже хранится |
| `search_exercises` — подбор упражнений | фильтры: группа мышц, мышца, `rig`, `require`, `isDurationBased`, текст (GIN trgm индекс по `Action.search`); роли мышц, `base`, похожие упражнения | `Action`, `SimilarExercises`, `Muscle` | Уже хранится |
| `get_equipment` — ограничения зала | `EquipmentRig`: `minWeight`, `step`, `maxWeight`; `EquipmentRequire`: `type` | `Equipment` | Уже хранится |
| `get_next_progression` — **симуляция** следующих подходов | `ProgressionStrategySimple.strength / mass / loss / duration` от последних выполненных подходов с опциями текущего периода | чистая функция + `ProgressionStrategySimpleOpts` | Этап 1 |
| `preview_training` — **симуляция** тренировки | сложность и время (`calculateTrainingScores`), нагрузка по группам (`distributeExerciseLoad`), подпись (`buildMuscleSignature`) — без записи в БД | чистые функции | Этап 1 |
| `validate_plan` — проверка плана против оборудования | `Action.rig` ∈ `EquipmentRig.type`, `Action.require` ∈ `EquipmentRequire.type`, веса в `[minWeight, maxWeight]` с шагом `step` | новая чистая функция | Этап 1 (сейчас не проверяется нигде) |
| `detect_plateau`, `detect_recovery_conflicts`, `detect_adherence`, `correlate_wellness_load` | см. этап 2 | чистые функции от уже сохранённых полей | Этап 2 |
| `get_weekly_load` — нагрузка по группам × неделя | `SUM(plannedLoad)`, `SUM(executedLoad)` `GROUP BY muscleGroupId, date_trunc('week', plannedTo)`; конфликт восстановления — тренировка на ту же группу < 72 ч назад | `$queryRaw` + `TrainingMuscleLoad` (денормализован `userId`) | Этап 2 |
| `get_weekly_digest` — готовая сводка недели | — | новая таблица `WeeklyDigest` | Этап 3 |

## Этапы

### Этап 0 — каркас MCP, PAT, чтение, Resources и Prompts

Только чтение уже хранящихся данных. Одна миграция — таблица токенов.

- `prisma/schema.prisma`: модель `McpToken` — `id`, `userId`, `name`, `tokenHash` (sha256), `scopes` (`read` / `write`), `expiresAt?`, `revokedAt?`, `lastUsedAt?`, `createdAt`; индекс по `tokenHash`, по `userId`
- Миграция: `prisma/migrations/YYYYMMDDHHMMSS_mcp_token/migration.sql`
- `src/mcp/auth.ts` — разбор `Authorization: Bearer mgmcp_…`, хэширование, проверка отзыва/срока/scope, обновление `lastUsedAt`
- `src/mcp/server.ts` — регистрация инструментов, `src/app/api/mcp/route.ts` — Streamable HTTP (POST/GET/DELETE), zod-схемы на каждый вход, ошибки в формате MCP
- `src/mcp/tools/read/*.ts` — read-инструменты из таблицы выше; бизнес-логика не дублируется, вызываются функции `src/core/*` и `src/mobile/*`
- `src/mcp/resources.ts` — `meingym://profile`, `meingym://period/current`, `meingym://glossary` (формулы метрик и что означает каждое число), `meingym://exercises/{actionId}`
- `src/mcp/prompts.ts` — `analyze_last_training`, `plan_week`, `explain_plateau`, `review_period`, `propose_next_training`
- Тесты: `src/tests/mcp/auth.test.ts`, `src/tests/mcp/read-tools.test.ts`

### Этап 1 — симуляция, guardrails, запись

- `src/core/simulation.ts` — обёртки над `ProgressionStrategySimple`, `calculateTrainingScores`, `distributeExerciseLoad`, `buildMuscleSignature`; ничего не пишут в БД
- `src/core/equipmentConstraints.ts` — чистая проверка плана против набора оборудования
- `src/mcp/guards.ts` — общие проверки записи:
  - тренировка не начата (`startedAt == null`) для изменения и удаления — но для правки подходов дополнительно проверять отсутствие подходов с данными, см. «Риски»
  - `plannedTo` не в прошлом (как в `handleTrainingUpdate`)
  - дубликат упражнения в тренировке (как в `handleAddExercise`)
  - scope `write` у токена
  - лимит сложности на тренировку — предупреждение или блок (открытая ручка)
- `src/mcp/tools/write/*.ts` — `create_training`, `repeat_training`, `add_exercise_to_training`, `remove_exercise_from_training`, `update_training_approaches`, `update_training`, `delete_training`, `create_period`, `end_period`, `update_progression_opts`, `add_weight`, `apply_difficulty_boost`, `revert_difficulty_boost`
- Каждая запись — `prisma.$transaction` с тем же набором пересчётов, что в веб-экшенах: `recomputeTrainingMuscleStats` → `recalculateTrainingDifficulty` → `recomputeTrainingMuscleLoad`, плюс `TrainingTimeAvgScorer`
- Порядок для агента: `preview_training` → `validate_plan` → `create_training` + `add_exercise_to_training`
- Тесты: `src/tests/core/simulation.test.ts`, `src/tests/core/equipmentConstraints.test.ts`, `src/tests/mcp/guards.test.ts`, `src/tests/mcp/write-tools.test.ts`

### Этап 2 — детекторы и недельные агрегации

Чистые функции от уже сохранённых полей, без миграций.

- `src/core/detectors/plateau.ts` — плато и регресс по `TrainingExerciseScore` и по like-for-like `delta`
- `src/core/detectors/recovery.ts` — конфликты восстановления (вынести из `computeHeatmap`, чтобы использовать без heatmap)
- `src/core/detectors/adherence.ts` — план / выполнено / пропущено по `resolveTrainingStatus`
- `src/core/detectors/wellnessLoad.ts` — связь `burnoutScore`, `sleep`, `stress` с `executedDifficultyScore`; только при достаточном n
- `src/core/detectors/underloaded.ts` — чистая часть `findUnderLoadedMuscles` с параметром окна
- `src/mcp/tools/read/weeklyLoad.ts` — `$queryRaw` + `date_trunc('week', "plannedTo")` по `TrainingMuscleLoad`; Prisma `groupBy` так не умеет
- Тесты: `src/tests/core/detectors/*.test.ts`

### Этап 3 — еженедельный дайджест и UI

- `prisma/schema.prisma`: модель `WeeklyDigest` — `id`, `userId`, `weekStart`, `payload Json`, `createdAt`; `@@unique([userId, weekStart])`
- Миграция: `prisma/migrations/YYYYMMDDHHMMSS_weekly_digest/migration.sql`
- `src/jobs/config.ts`: `queueNames.digest`, `jobNames.digest.weekly`
- `src/jobs/processors/digest.ts` + регистрация в `src/jobs/queues.ts` и `src/jobs/index.ts`, repeatable job по cron
- Backfill: `src/scripts/update-digests.ts` — **команду запускает пользователь** (`npm run update-digests`), агент не запускает
- `src/app/mcp-tokens/` — страница выпуска и отзыва PAT; `src/app/digests/` — просмотр сводок (Bootstrap, `table-responsive`, без inline-стилей)
- Тесты: `src/tests/core/digest.test.ts` (сборка payload), `src/tests/mcp/digest-tool.test.ts`

## Риски и найденные ограничения

- **Общий `ApproachesGroup`.** Решено: вариант «снимок + публикация». `createExercise` клонирует текущую группу в собственную группу упражнения, а правка плана создаёт новую группу и переподставляет её, не удаляя подходы. Реализовано в `src/core/approachGroups.ts`; для старых данных нужен `npm run split-shared-approach-groups -- --apply`.
- **Каскадное удаление выполнений.** `TrainingExerciseExecution.approachId` имеет `onDelete: Cascade`. Правка плана больше не делает `approach.deleteMany`, поэтому каскад не срабатывает; кроме того, `replaceTrainingApproachGroup` отказывает, если по упражнению есть подходы с данными.
- **Критерий запрета — данные, а не `startedAt`.** `createExecutions` в `src/app/trainings/[id]/execute/page.tsx` создаёт заготовки подходов при отрисовке страницы, ещё до старта тренировки, а мобильная синхронизация может прислать выполненные подходы с `startedAt: null`. Поэтому `startedAt == null` сам по себе не гарантирует, что данных нет. Guard должен проверять наличие подходов с данными (`executedAt != null`, или `liftedCount > 0`, или `liftedWeight > 0`, или `isPassed`) — см. `isPlaceholderExecution` / `hasDataBearingExecution` в `src/core/approachGroups.ts`.
- **Оборудование нигде не валидируется.** `createExercise` не проверяет, что у пользователя есть нужный `rig` / `require`. Для планов от агента это обязательная проверка (этап 1).
- **ML-оценка времени ненадёжна.** `TrainingTimeMLScorer` ходит на внешний сервис `127.0.0.1:5001`. В MCP использовать `estimateExerciseTimeInMins` / `TrainingTimeAvgScorer`.
- **`computeHeatmap` тяжёлая** — перебор недель × групп × тренировок × нагрузок. Для MCP нужен лимит периода или агрегация в БД (этап 2).
- **`findUnderLoadedMuscles` смотрит только 5 последних тренировок** с болезненностью — для аналитики мало, окно нужно параметризовать.

## Список тестов

- [ ] `src/tests/mcp/auth.test.ts` — хэш токена, отзыв, срок жизни, scope, отказ при чужом/просроченном токене
- [ ] `src/tests/core/simulation.test.ts` — `get_next_progression` и `preview_training`; граничные: нет выполнений, нет веса для `rig = OTHER`, duration-упражнение, одна точка истории
- [ ] `src/tests/core/equipmentConstraints.test.ts` — нет нужного rig/require, вес вне `[min, max]`, шаг диска, пустой набор оборудования
- [ ] `src/tests/mcp/guards.test.ts` — начатая тренировка, прошедшая дата, дубликат упражнения, токен без `write`
- [ ] `src/tests/core/detectors/*.test.ts` — плато, конфликты 72 ч, adherence, корреляция при малом n
- [ ] `src/tests/core/digest.test.ts` — сборка payload за неделю, пустая неделя, границы недели
- [ ] Граничные случаи во всех: нет данных, 0 записей, `muscleSignature = null`, одна запись
- [ ] Численная точность: `closeTo` для процентов, средних и долей нагрузки
- [ ] Формат входных данных — `Pick<Training, …>` с типом-алиасом, без полных моков Prisma
- [ ] `npx tsc --noEmit` без ошибок
- [ ] `npm run test:core`, `npm run test:mobile`, `npm run test:tools` — все зелёные

## Открытые продуктовые ручки

- Общий `ApproachesGroup`: закрыто — вариант «снимок + публикация».
- Лимит сложности на тренировку — жёсткий блок или предупреждение в ответе инструмента?
- Порог окна восстановления 72 ч — зафиксировать или сделать параметром инструмента?
- Плато: сколько точек без роста считать плато и какой порог дельты?
- Корреляция «самочувствие ↔ нагрузка»: минимальный n и метод (Пирсон / Спирмен); как подавать вывод, чтобы не выдавать корреляцию за причинность.
- Запись самочувствия и болезненности: предлагаю оставить read-only — это субъективные данные пользователя. Подтвердить.
- Срок жизни PAT, привязка к IP, нужен ли UI выпуска токенов на этапе 3 или достаточно скрипта.
- Дайджест: всем пользователям с активным периодом или по флагу; день недели и час запуска.
- Транспорт: только Streamable HTTP или дополнительно SSE для старых клиентов.
- Нужны ли MCP-уведомления (resource subscriptions) или достаточно опроса.
