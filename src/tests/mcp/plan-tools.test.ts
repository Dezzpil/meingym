import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Prisma } from "@prisma/client";
import type { McpAuthContext } from "@/mcp/auth";
import { prisma } from "@/tools/db";
import { registerPlanReadTools } from "@/mcp/tools/read/plans";
import { registerPlanWriteTools } from "@/mcp/tools/write/plans";
import { createMcpServer } from "@/mcp/server";

const READ_TOOLS = ["list_plans", "get_plan", "preview_plan", "review_plan"];

const WRITE_TOOLS = [
  "create_plan",
  "update_plan",
  "activate_plan",
  "archive_plan",
  "set_plan_templates",
  "generate_plan_slots",
  "update_plan_slot",
  "materialize_plan_slots",
];

const WORKFLOW = [
  "preview_plan",
  "create_plan",
  "set_plan_templates",
  "generate_plan_slots",
  "activate_plan",
  "materialize_plan_slots",
];

const readOnly: McpAuthContext = { tokenId: 1, userId: "u1", scopes: ["read"] };
const writable: McpAuthContext = {
  tokenId: 2,
  userId: "u1",
  scopes: ["read", "write"],
};

const WRITE_GUARD_MARKER = "ЗАПИСЬ ИЗ ИНСТРУМЕНТА ЧТЕНИЯ";

type ToolResult = {
  content?: { type: string; text?: string }[];
  isError?: boolean;
};

async function connect(ctx: McpAuthContext) {
  const server = new McpServer(
    { name: "meingym-test", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  registerPlanReadTools(server, ctx);
  registerPlanWriteTools(server, ctx);

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

function textOf(result: unknown): string {
  const content = (result as ToolResult).content;
  return (content ?? []).map((item) => item.text ?? "").join("\n");
}

/**
 * Вызов инструмента: отказом считается и `isError`, и протокольная ошибка
 * (схема входа проверяется ещё на стороне SDK).
 */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ refused: boolean; text: string }> {
  try {
    const result = await client.callTool({ name, arguments: args });
    return { refused: (result as ToolResult).isError === true, text: textOf(result) };
  } catch (e) {
    return { refused: true, text: e instanceof Error ? e.message : String(e) };
  }
}

const VALID_WRITE_ARGS: Array<[string, Record<string, unknown>]> = [
  [
    "create_plan",
    { goalText: "Сила в жиме", durationWeeks: 4, trainingsPerWeek: 3 },
  ],
  ["update_plan", { planId: 1, goalText: "Новая цель" }],
  ["activate_plan", { planId: 1 }],
  ["archive_plan", { planId: 1 }],
  [
    "set_plan_templates",
    {
      planId: 1,
      templates: [
        { name: "Верх", exercises: [{ actionId: 10, purpose: "STRENGTH" }] },
      ],
    },
  ],
  ["generate_plan_slots", { planId: 1 }],
  ["update_plan_slot", { planId: 1, slotId: 2, status: "SKIPPED" }],
  ["materialize_plan_slots", { planId: 1 }],
];

describe("регистрация инструментов плана", () => {
  it("инструменты чтения помечены как не меняющие данные", async () => {
    const client = await connect(writable);
    const { tools } = await client.listTools();

    for (const name of READ_TOOLS) {
      const tool = tools.find((item) => item.name === name);
      assert.ok(tool, `${name} не зарегистрирован`);
      assert.equal(tool?.annotations?.readOnlyHint, true, name);
      assert.ok((tool?.description ?? "").length > 0, name);
    }
  });

  it("инструменты записи помечены как меняющие данные", async () => {
    const client = await connect(writable);
    const { tools } = await client.listTools();

    for (const name of WRITE_TOOLS) {
      const tool = tools.find((item) => item.name === name);
      assert.ok(tool, `${name} не зарегистрирован`);
      assert.equal(tool?.annotations?.readOnlyHint, false, name);
      assert.equal(tool?.annotations?.destructiveHint, true, name);
      assert.ok((tool?.description ?? "").length > 0, name);
    }
  });

  it("описания подсказывают порядок работы с планом", async () => {
    const client = await connect(writable);
    const { tools } = await client.listTools();

    for (const name of ["create_plan", "set_plan_templates", "generate_plan_slots", "activate_plan", "materialize_plan_slots"]) {
      const description =
        tools.find((tool) => tool.name === name)?.description ?? "";
      for (const step of WORKFLOW) {
        assert.ok(
          description.includes(step),
          `${name}: в описании нет шага ${step}`,
        );
      }
    }
  });

  it("описания напоминают, что пересмотр делает агент, а решает человек", async () => {
    const client = await connect(writable);
    const { tools } = await client.listTools();

    const review = tools.find((tool) => tool.name === "review_plan");
    assert.match(review?.description ?? "", /автоматической адаптации нет/);

    const create = tools.find((tool) => tool.name === "create_plan");
    assert.match(create?.description ?? "", /review_plan/);
  });

  it("без scope read инструменты чтения не регистрируются", async () => {
    const client = await connect({ tokenId: 3, userId: "u1", scopes: ["write"] });
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);

    for (const name of READ_TOOLS) {
      assert.ok(!names.includes(name), `${name} зарегистрирован без scope read`);
    }
  });
});

describe("валидация входов инструментов плана", () => {
  const basePlan = {
    goalText: "Сила в жиме",
    durationWeeks: 4,
    trainingsPerWeek: 3,
  };

  it("отклоняет неверную длительность плана", async () => {
    const client = await connect(writable);

    for (const durationWeeks of [5, 0, "4"]) {
      const result = await call(client, "create_plan", {
        ...basePlan,
        durationWeeks,
      });
      assert.ok(result.refused, `длительность ${String(durationWeeks)} принята`);
    }
  });

  it("отклоняет неверную регулярность", async () => {
    const client = await connect(writable);
    const result = await call(client, "create_plan", {
      ...basePlan,
      trainingsPerWeek: 5,
    });

    assert.ok(result.refused, "регулярность 5 принята");
  });

  it("отклоняет удобное время не в формате HH:MM", async () => {
    const client = await connect(writable);

    for (const preferredTime of ["25:00", "9:00", "18-00", "утром"]) {
      const result = await call(client, "create_plan", {
        ...basePlan,
        preferredTime,
      });
      assert.ok(result.refused, `время «${preferredTime}» принято`);
    }
  });

  it("требует actionId у цели по упражнению", async () => {
    const client = await connect(writable);

    for (const kind of ["EXERCISE_RESULT", "EXERCISE_SCORE", "RECORD"]) {
      const result = await call(client, "create_plan", {
        ...basePlan,
        targets: [{ kind, targetValue: 100, recordType: "MAX_WEIGHT" }],
      });

      assert.ok(result.refused, `цель ${kind} без actionId принята`);
      assert.match(result.text, /actionId/, kind);
    }
  });

  it("требует recordType и muscleGroupId у соответствующих целей", async () => {
    const client = await connect(writable);

    const record = await call(client, "create_plan", {
      ...basePlan,
      targets: [{ kind: "RECORD", actionId: 10, targetValue: 100 }],
    });
    assert.ok(record.refused, "RECORD без recordType принят");
    assert.match(record.text, /recordType/);

    const load = await call(client, "create_plan", {
      ...basePlan,
      targets: [{ kind: "MUSCLE_LOAD", targetValue: 100 }],
    });
    assert.ok(load.refused, "MUSCLE_LOAD без muscleGroupId принят");
    assert.match(load.text, /muscleGroupId/);
  });

  it("отклоняет некорректные даты и id", async () => {
    const client = await connect(writable);

    const planId = await call(client, "get_plan", { planId: "abc" });
    assert.ok(planId.refused, "get_plan принял planId строкой");

    const date = await call(client, "create_plan", {
      ...basePlan,
      startDate: "не дата",
    });
    assert.ok(date.refused, "create_plan принял startDate не датой");
  });

  it("не принимает пустые правки плана и слота", async () => {
    const client = await connect(writable);

    const plan = await call(client, "update_plan", { planId: 1 });
    assert.ok(plan.refused, "update_plan без полей принят");
    assert.match(plan.text, /ни одного поля/);

    const slot = await call(client, "update_plan_slot", {
      planId: 1,
      slotId: 2,
    });
    assert.ok(slot.refused, "update_plan_slot без полей принят");
    assert.match(slot.text, /ни одного поля/);
  });

  it("не принимает перевёрнутое окно материализации", async () => {
    const client = await connect(writable);
    const result = await call(client, "materialize_plan_slots", {
      planId: 1,
      from: "2026-12-20",
      to: "2026-12-10",
    });

    assert.ok(result.refused, "from позже to принят");
    assert.match(result.text, /from/);
  });
});

describe("запрет записи без scope write", () => {
  for (const [name, args] of VALID_WRITE_ARGS) {
    it(`${name} отклоняется токеном только на чтение`, async () => {
      const client = await connect(readOnly);
      const result = await call(client, name, args);

      assert.ok(result.refused, name);
      assert.match(result.text, /scope write/, name);
    });
  }
});

/** Записи, которые делает сам сервис: архивирование планов закрытых периодов. */
function isArchiveHousekeeping(args: unknown): boolean {
  const call = args as
    | { where?: Record<string, unknown>; data?: Record<string, unknown> }
    | undefined;
  const where = call?.where;
  if (!where || typeof where !== "object") return false;
  return (
    where.status !== undefined &&
    typeof where.Period === "object" &&
    where.Period !== null &&
    call?.data?.status === "ARCHIVED"
  );
}

const WRITE_METHODS = [
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
] as const;

/**
 * Любая запись в БД, кроме сервисного архивирования планов закрытых периодов,
 * превращается в исключение и попадает в список `unexpected`.
 */
async function withGuardedWrites<T>(run: () => Promise<T>): Promise<{
  result: T;
  unexpected: string[];
  housekeeping: number;
}> {
  const unexpected: string[] = [];
  let housekeeping = 0;
  const restores: (() => void)[] = [];

  const patch = (target: any, method: string, impl: unknown) => {
    const hadOwn = Object.getOwnPropertyDescriptor(target, method) !== undefined;
    const original = target[method];
    target[method] = impl;
    restores.push(() => {
      if (hadOwn) target[method] = original;
      else delete target[method];
    });
  };

  const models = Prisma.dmmf.datamodel.models.map(
    (model) => model.name[0].toLowerCase() + model.name.slice(1),
  );

  for (const model of models) {
    const delegate = (prisma as any)[model];
    if (!delegate) continue;
    for (const method of WRITE_METHODS) {
      if (typeof delegate[method] !== "function") continue;
      patch(delegate, method, async (args: unknown) => {
        if (
          model === "trainingPlan" &&
          method === "updateMany" &&
          isArchiveHousekeeping(args)
        ) {
          housekeeping += 1;
          return { count: 0 };
        }
        unexpected.push(`${model}.${method}`);
        throw new Error(`${WRITE_GUARD_MARKER}: ${model}.${method}`);
      });
    }
  }

  for (const method of ["$transaction", "$executeRaw", "$executeRawUnsafe"]) {
    patch(prisma as any, method, async () => {
      unexpected.push(method);
      throw new Error(`${WRITE_GUARD_MARKER}: ${method}`);
    });
  }

  try {
    const result = await run();
    return { result, unexpected, housekeeping };
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
}

describe("инструменты чтения плана не пишут в БД", () => {
  it("list_plans, get_plan, preview_plan и review_plan обходятся без записи", async () => {
    const planRow = {
      id: 7,
      periodId: 3,
      status: "ACTIVE",
      goalText: "Сила в жиме",
      durationWeeks: 4,
      startDate: new Date("2026-12-01T00:00:00.000Z"),
      endDate: new Date("2026-12-29T00:00:00.000Z"),
      trainingsPerWeek: 3,
      preferredDays: [1, 3, 5],
      preferredTime: "18:00",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
      Period: {
        id: 3,
        startDate: new Date("2026-11-01T00:00:00.000Z"),
        endDate: null,
        isCurrent: true,
      },
      _count: { Slots: 12, Targets: 2, Templates: 3 },
    };

    const { result, unexpected } = await withGuardedWrites(async () => {
      const originalFindMany = (prisma as any).trainingPlan.findMany;
      const originalFindFirst = (prisma as any).trainingPlan.findFirst;
      (prisma as any).trainingPlan.findMany = async () => [planRow];
      (prisma as any).trainingPlan.findFirst = async () => null;

      try {
        const client = await connect(writable);
        const list = await call(client, "list_plans", {});
        const active = await call(client, "get_plan", {});
        const byId = await call(client, "get_plan", { planId: 7 });
        const preview = await call(client, "preview_plan", { planId: 7 });
        const review = await call(client, "review_plan", { planId: 7 });
        return { list, active, byId, preview, review };
      } finally {
        (prisma as any).trainingPlan.findMany = originalFindMany;
        (prisma as any).trainingPlan.findFirst = originalFindFirst;
      }
    });

    assert.deepEqual(unexpected, [], `запись из инструмента чтения: ${unexpected.join(", ")}`);
    assert.ok(!result.list.refused, `list_plans: ${result.list.text}`);

    const listed = JSON.parse(result.list.text);
    assert.equal(listed.meta.total, 1);
    assert.equal(listed.items[0].counts.slots, 12);
    assert.equal(listed.items[0].period.id, 3);

    assert.ok(result.active.refused, "get_plan без плана должен ответить отказом");
    assert.ok(result.byId.refused, "get_plan несуществующего плана должен ответить отказом");
    assert.ok(result.preview.refused, "preview_plan несуществующего плана должен ответить отказом");
    assert.ok(result.review.refused, "review_plan несуществующего плана должен ответить отказом");

    for (const [name, item] of Object.entries(result)) {
      assert.ok(
        !item.text.includes(WRITE_GUARD_MARKER),
        `${name} attempted a write: ${item.text}`,
      );
    }
  });
});

describe("сервер MCP: план в инвентаре, промпт и глоссарий", () => {
  async function connectFull() {
    const server = createMcpServer(writable);
    const client = new Client({ name: "test", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    return client;
  }

  it("инструменты плана зарегистрированы в общем сервере", async () => {
    const client = await connectFull();
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);

    for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) {
      assert.ok(names.includes(name), `${name} не зарегистрирован в сервере`);
    }
  });

  it("промпт plan_period не вытесняет plan_week", async () => {
    const client = await connectFull();
    const { prompts } = await client.listPrompts();
    const names = prompts.map((prompt) => prompt.name);

    assert.ok(names.includes("plan_period"), "нет промпта plan_period");
    assert.ok(names.includes("plan_week"), "пропал промпт plan_week");
  });

  it("глоссарий описывает план тренировок", async () => {
    const client = await connectFull();
    const result = await client.readResource({ uri: "meingym://glossary" });
    const text = result.contents
      .map((content) => ("text" in content ? (content.text ?? "") : ""))
      .join("\n");

    assert.ok(text.includes("План тренировок"), "нет раздела про план");
    for (const term of ["PlanSlot", "PlanTemplate", "PlanTarget", "baseline", "Сигналы"]) {
      assert.ok(text.includes(term), `в глоссарии нет «${term}»`);
    }
  });
});
