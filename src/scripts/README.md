# Скрипты обслуживания БД

Одноразовые утилиты, которые правят данные напрямую через Prisma (`@/tools/db`), минуя HTTP и серверные экшены. Нужны для массовых пересчётов после миграций или изменения правил в `src/core`.

Запуск — через npm-скрипты (они добавляют `--import tsx`, поэтому `@/*` резолвится):

```bash
npm run update-actions
npm run update-training-exercises
npm run update-approaches-groups
npm run update-personal-records
npm run create-equip-for-users
npm run collect-exercise-time
npm run mobile-auth-test <email>
npm run split-shared-approach-groups
npm run cleanup-orphan-approach-groups
npm run update-digests
npm run update-checkup-flags
npm run create-mcp-token <email>
```

Скрипты работы с группами подходов по умолчанию только печатают план и ничего не пишут в БД — изменения применяются флагом `--apply`.

Переменные окружения каждый скрипт поднимает сам через `dotenv`: все читают `.env.local`, исключение — `mobile-auth-test.ts`, он грузит `.env` (симлинк на `.env.local`).

## Группы подходов

### split-shared-approach-groups.ts

Разводит общие группы подходов: если на одну `ApproachesGroup` ссылается несколько упражнений разных тренировок, каждое кроме одного получает собственный снимок. Одно упражнение остаётся на исходной группе, поэтому указатель `currentApproachGroupId` сохраняется. Заготовки подходов у перенесённых упражнений удаляются, подходы с данными не трогаются. Нужен для данных, созданных до появления снимка в `createExercise`.

```bash
npm run split-shared-approach-groups            # план
npm run split-shared-approach-groups -- --apply
```

### cleanup-orphan-approach-groups.ts

Удаляет группы подходов, на которые не ссылается ни одно упражнение, ни одна цель и ни один подход с данными. Такие группы копятся после правок плана (правка создаёт новую группу) и после удаления тренировок.

```bash
npm run cleanup-orphan-approach-groups            # список
npm run cleanup-orphan-approach-groups -- --apply
```

## Пересчёт справочников и статистики

### update-actions.ts

Прогоняет все упражнения через `handleUpdate` из `src/app/actions/actions.ts`, чтобы применилась актуальная логика пересчёта (например базовость с учётом размера мышцы). Читает `Action` вместе с мышцами agony/synergy/stabilizer/antagonist, ошибки по отдельному упражнению не останавливают общий прогон.

### update-training-exercises.ts

Для `TrainingExercise` с пропущенной статистикой (`liftedMax` или `liftedCountMean` равны 0) пересобирает статистику по всем execution'ам и сохраняет её; если у упражнения нет `TrainingExerciseScore`, создаёт оценку через `createScore`.

### update-approaches-groups.ts

То же для групп подходов: заполняет missing `max` / `countTotal` / `countMean` на основе входящих `Approach`.

### update-personal-records.ts

Полный пересчёт `PersonalRecord` для всех пользователей: тренировки идут от самых ранних к последним по `completedAt`, считаются рекорды за всё время и внутри тренировочных периодов. Идемпотентен — существующие записи удаляются и создаются заново, поэтому полезен после правки или удаления прошлых тренировок.

## Чекапы

### update-checkup-flags.ts

Переводит старые шкалы 1–5 в переключатели: `preWorkout` → `preWorkoutTaken`, `stress` → `stressPresent` (порог — 4 и выше, см. `legacyWellbeingToFlag` в `src/core/checkup.ts`). Заполняются только пустые флаги, поэтому уже сохранённые ответы не перезаписываются и прогон можно повторять. Нужен после миграции `20261207100000_add_checkup_flags`, чтобы история не выглядела как «никто не отвечал».

```bash
npm run update-checkup-flags              # план: какие значения получат первые 20 записей
npm run update-checkup-flags -- --apply   # записать
```

После применения стоит пересобрать дайджесты (`npm run update-digests`): в сохранённых payload за прошлые недели ещё лежат `avgPreWorkout`/`avgStress` вместо долей.

## Еженедельные дайджесты

### update-digests.ts

Backfill еженедельных дайджестов `WeeklyDigest` за N прошлых недель (по умолчанию 12) для всех пользователей, у которых в этом диапазоне были тренировки. Неделя приводится к понедельнику 00:00 локально, payload собирается `buildWeeklyDigestPayload` (`src/core/digest.ts`) из тренировок, `TrainingMuscleLoad`, `Checkup`, `PersonalRecord` и болезненности. Идемпотентен: запись идёт через upsert по `(userId, weekStart)`, поэтому прогон можно повторять после правок тренировок. Тот же расчёт каждую неделю делает воркер (`src/jobs/processors/digest.ts`).

```bash
npm run update-digests                        # план: список недель и пользователей, без записи
npm run update-digests -- --apply             # пересчитать и записать 12 недель
npm run update-digests -- --weeks=4 --apply   # за четыре недели
```

## Токены MCP

### create-mcp-token.ts

Выпускает персональный токен доступа к MCP-серверу (`/api/mcp`) для пользователя по email. Полный токен печатается один раз — в базе остаётся только sha256-хэш. Права: `read` всегда, `write` — по флагу. Нужен, чтобы получить первый токен без браузера; дальше токены выпускаются и отзываются на странице `/mcp-tokens`.

```bash
npm run create-mcp-token -- user@example.com                          # read, 90 дней
npm run create-mcp-token -- user@example.com --name "Qoder" --write   # read + write, 90 дней
npm run create-mcp-token -- user@example.com --name "Скрипт" --never   # бессрочный
```

## Данные пользователей

### create-equipments-for-users.ts

Тем пользователям, у которых ещё нет ни одного `Equipment`, создаёт набор по умолчанию «Тренажерный зал» с грифом, блоками, гантелями и гирями и требованиями (скамья, верхняя перекладина, тренажёр). Нужен для аккаунтов, созданных до появления авторской инициализации оборудования в `setupNewUser`.

## Оценка времени тренировки

### collect-exercise-time.ts

Собирает датасет (NDJSON) для ML-скорера `TrainingTimeMLScorer` — экспорт фактического времени подходов по упражнениям, целям и весу пользователя. Скрипт и сам ML-скорер оставлены, но в приложении этот путь не используется: активен `TrainingTimeAvgScorer` с нормативами времени на подход по цели (`STRENGTH` 5 мин, `MASS` 3.5 мин, `LOSS` 2 мин, `src/core/trainingTime/estimate.ts`).

## Проверка мобильного API

### mobile-auth-test.ts

Ручной smoke-тест аутентификации мобильного клиента: берёт `MOBILE_HMAC_SECRET`, подписывает `email:timestamp` и по HTTPS вызывает `POST /api/mobile/v1/auth/exchange`, затем `GET /api/mobile/v1/me` и `GET /api/mobile/v1/exercises` с полученным JWT. Хост по умолчанию `127.0.0.1`; при `NODE_ENV=development` подставляется `meingym.online`. Требования к окружению и формат ответов — в `docs/mobile-trainings-api.md`.
