import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpAuthContext } from "@/mcp/auth";
import { registerWriteTools } from "@/mcp/tools/write";
import { registerSimulationTools } from "@/mcp/tools/read/simulation";

const readOnly: McpAuthContext = { tokenId: 1, userId: "u1", scopes: ["read"] };

const WRITE_TOOLS = [
  "create_training",
  "repeat_training",
  "add_exercise_to_training",
  "remove_exercise_from_training",
  "update_training_approaches",
  "update_training",
  "delete_training",
  "create_period",
  "end_period",
  "update_progression_opts",
  "add_weight",
  "apply_difficulty_boost",
  "revert_difficulty_boost",
];

const SIMULATION_TOOLS = [
  "get_next_progression",
  "preview_training",
  "validate_plan",
];

async function connect(ctx: McpAuthContext) {
  const server = new McpServer(
    { name: "meingym-test", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  registerSimulationTools(server, ctx);
  registerWriteTools(server, ctx);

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
  const content = (result as { content?: { type: string; text?: string }[] })
    .content;
  return (content ?? []).map((item) => item.text ?? "").join("\n");
}

describe("регистрация инструментов записи", () => {
  it("регистрирует все инструменты записи", async () => {
    const client = await connect(readOnly);
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);

    for (const name of WRITE_TOOLS) {
      assert.ok(names.includes(name), `${name} не зарегистрирован`);
    }
  });

  it("помечает инструменты записи как меняющие данные", async () => {
    const client = await connect(readOnly);
    const { tools } = await client.listTools();

    for (const name of WRITE_TOOLS) {
      const tool = tools.find((item) => item.name === name);
      assert.equal(tool?.annotations?.readOnlyHint, false, name);
      assert.equal(tool?.annotations?.destructiveHint, true, name);
      assert.ok((tool?.description ?? "").length > 0, name);
    }
  });

  it("отдаёт схему входа и порядок работы для агента", async () => {
    const client = await connect(readOnly);
    const { tools } = await client.listTools();

    const create = tools.find((tool) => tool.name === "create_training");
    assert.ok(create?.inputSchema?.properties?.plannedTo);
    assert.match(create?.description ?? "", /validate_plan/);

    const add = tools.find((tool) => tool.name === "add_exercise_to_training");
    assert.ok(add?.inputSchema?.properties?.actionId);
  });
});

describe("отказ без scope write", () => {
  const calls: Array<[string, Record<string, unknown>]> = [
    ["create_training", { plannedTo: "2026-12-20T10:00:00Z" }],
    ["repeat_training", { trainingId: 1, plannedTo: "2026-12-20T10:00:00Z" }],
    [
      "add_exercise_to_training",
      { trainingId: 1, actionId: 2, purpose: "STRENGTH" },
    ],
    ["remove_exercise_from_training", { exerciseId: 3 }],
    [
      "update_training_approaches",
      { trainingId: 1, groupId: 2, approaches: [{ weight: 60, count: 5 }] },
    ],
    ["update_training", { trainingId: 1, isCircuit: true }],
    ["delete_training", { trainingId: 1 }],
    ["create_period", {}],
    ["end_period", {}],
    ["update_progression_opts", { opts: { equipmentStep: 2.5 } }],
    ["add_weight", { value: 80 }],
    ["apply_difficulty_boost", { trainingId: 1 }],
    ["revert_difficulty_boost", { trainingId: 1 }],
  ];

  for (const [name, args] of calls) {
    it(`${name} отклоняется токеном только на чтение`, async () => {
      const client = await connect(readOnly);
      const result = await client.callTool({ name, arguments: args });

      assert.equal((result as { isError?: boolean }).isError, true, name);
      assert.match(textOf(result), /scope write/, name);
    });
  }
});

describe("регистрация инструментов симуляции", () => {
  it("регистрирует инструменты чтения как не меняющие данные", async () => {
    const client = await connect(readOnly);
    const { tools } = await client.listTools();

    for (const name of SIMULATION_TOOLS) {
      const tool = tools.find((item) => item.name === name);
      assert.ok(tool, `${name} не зарегистрирован`);
      assert.equal(tool?.annotations?.readOnlyHint, true, name);
    }
  });
});
