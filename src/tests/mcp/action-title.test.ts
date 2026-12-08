import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "@/mcp/server";
import type { McpAuthContext } from "@/mcp/auth";
import { prisma } from "@/tools/db";

// Prisma хранит пустой псевдоним как "" (см. src/scripts/update-actions.ts), а не как null,
// поэтому фолбэк на название обязан быть через `||` — иначе агент получает пустые заголовки.

const CTX: McpAuthContext = {
  tokenId: 1,
  userId: "u1",
  scopes: ["read", "write"],
};

const CURL_TITLE = "Сгибание рук с гантелями";
const PUSH_TITLE = "Отжимания от пола классические";
const PUSH_ALIAS = "Отжимания от пола";

async function connect() {
  const server = createMcpServer(CTX);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);
  return client;
}

function payloadOf(result: unknown): any {
  const content = (result as { content?: { type: string; text?: string }[] })
    .content;
  const text = (content ?? []).map((item) => item.text ?? "").join("\n");
  assert.ok(text, "инструмент вернул пустой ответ");
  return JSON.parse(text);
}

function makeAction(overrides: Record<string, unknown> = {}) {
  return {
    id: 50,
    title: CURL_TITLE,
    alias: "",
    isDurationBased: false,
    MusclesAgony: [{ Muscle: { Group: { title: "Руки" } } }],
    ...overrides,
  };
}

function makeTrainingExercise(action: unknown, overrides: Record<string, unknown> = {}) {
  return {
    id: 1317,
    purpose: "MASS",
    isPassed: false,
    liftedSum: 1120,
    liftedCountTotal: 80,
    Action: action,
    ...overrides,
  };
}

function makeTraining(exercises: unknown[]) {
  return {
    id: 287,
    plannedTo: new Date("2026-11-10T21:00:00.000Z"),
    createdAt: new Date("2026-11-11T12:40:51.795Z"),
    startedAt: new Date("2026-11-11T18:39:53.185Z"),
    completedAt: new Date("2026-11-11T19:47:50.403Z"),
    isCircuit: false,
    periodId: 52,
    equipmentId: 2,
    repeatedFromId: null,
    commonComment: null,
    completeComment: null,
    difficultyScore: 27,
    executedDifficultyScore: 0,
    muscleSignature: "9f649f855fb6595771499c2b1428b03d41ed2583",
    timeScoreInMins: 81,
    TrainingExercise: exercises,
    MuscleLoad: [
      {
        plannedLoad: 9,
        executedLoad: 0,
        agonyCnt: 3,
        MuscleGroup: { title: "Руки" },
      },
    ],
    PersonalRecords: [{ id: 9418, previousValue: null }],
  };
}

const originalTrainingFindMany = prisma.training.findMany;
const originalTrainingCount = prisma.training.count;
const originalRecordFindMany = prisma.personalRecord.findMany;
const originalExerciseFindMany = prisma.trainingExercise.findMany;

after(() => {
  (prisma.training as any).findMany = originalTrainingFindMany;
  (prisma.training as any).count = originalTrainingCount;
  (prisma.personalRecord as any).findMany = originalRecordFindMany;
  (prisma.trainingExercise as any).findMany = originalExerciseFindMany;
});

describe("Название упражнения при пустом alias", () => {
  it("list_trainings подставляет title в exerciseTitles", async () => {
    (prisma.training as any).findMany = async () => [
      makeTraining([
        makeTrainingExercise(makeAction()),
        makeTrainingExercise(
          makeAction({ id: 102, title: PUSH_TITLE, alias: PUSH_ALIAS }),
          { id: 1320 },
        ),
      ]),
    ];
    (prisma.training as any).count = async () => 1;

    const client = await connect();
    const payload = payloadOf(
      await client.callTool({ name: "list_trainings", arguments: { limit: 5 } }),
    );

    assert.deepEqual(payload.items[0].exerciseTitles, [
      CURL_TITLE,
      PUSH_ALIAS,
    ]);
    assert.deepEqual(
      payload.items[0].exerciseTitles.filter((title: string) => !title),
      [],
      "пустые названия в exerciseTitles",
    );
  });

  it("get_records подставляет title в actionTitle", async () => {
    (prisma.personalRecord as any).findMany = async () => [
      {
        id: 9418,
        actionId: 50,
        purpose: "MASS",
        type: "MAX_VOLUME",
        isAllTime: false,
        value: 1120,
        reps: null,
        trainingId: 287,
        trainingExerciseId: 1317,
        periodId: 52,
        achievedAt: new Date("2026-11-11T19:47:50.403Z"),
        previousValue: 1000,
        previousTrainingId: 285,
        previousAt: new Date("2026-10-26T12:35:25.534Z"),
        Action: makeAction(),
      },
    ];

    const client = await connect();
    const payload = payloadOf(
      await client.callTool({ name: "get_records", arguments: {} }),
    );

    assert.equal(payload.items[0].actionTitle, CURL_TITLE);
  });

  it("список ресурсов упражнений получает name из title", async () => {
    (prisma.trainingExercise as any).findMany = async () => [
      { actionId: 50, Action: { title: CURL_TITLE, alias: "" } },
    ];

    const client = await connect();
    const { resources } = await client.listResources();
    const exercise = resources.find(
      (resource) => resource.uri === "meingym://exercises/50",
    );

    assert.ok(exercise, "ресурс упражнения не найден в списке");
    assert.equal(exercise.name, CURL_TITLE);
    assert.match(exercise.description ?? "", new RegExp(CURL_TITLE));
  });

  it("в слое MCP не осталось nullish-фолбэков на alias", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".ts")) files.push(path);
      }
    };
    walk(join(process.cwd(), "src", "mcp"));

    const offenders = files
      .filter((path) => readFileSync(path, "utf8").includes("alias ??"))
      .map((path) => path.replace(`${process.cwd()}/`, ""));

    assert.deepEqual(offenders, [], `alias ?? в: ${offenders.join(", ")}`);
  });
});
