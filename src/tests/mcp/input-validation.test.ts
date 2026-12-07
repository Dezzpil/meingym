import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "@/mcp/server";
import type { McpAuthContext } from "@/mcp/auth";

const CTX: McpAuthContext = {
  tokenId: 1,
  userId: "user-1",
  scopes: ["read", "write"],
};

type JsonSchema = {
  properties?: Record<string, { type?: string; enum?: unknown[] }>;
};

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

/** Значение заведомо неверного типа для первого поля схемы. */
function brokenArgs(schema: JsonSchema | undefined): Record<string, unknown> | null {
  const properties = schema?.properties;
  if (!properties) return null;

  const [name, property] = Object.entries(properties)[0] ?? [];
  if (!name || !property) return null;

  switch (property.type) {
    case "number":
    case "integer":
      return { [name]: "не число" };
    case "string":
      return { [name]: 42 };
    case "boolean":
      return { [name]: "не булево" };
    case "array":
      return { [name]: "не массив" };
    case "object":
      return { [name]: "не объект" };
    default:
      return property.enum ? { [name]: "нет такого значения" } : null;
  }
}

describe("Валидация входа инструментов", () => {
  it("инструменты с входными параметрами отвечают ошибкой на некорректный аргумент", async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    const checked: string[] = [];

    for (const tool of tools) {
      const args = brokenArgs(tool.inputSchema as JsonSchema | undefined);
      if (!args) continue;

      let refused = false;
      try {
        const result = await client.callTool({ name: tool.name, arguments: args });
        refused = (result as { isError?: boolean }).isError === true;
      } catch {
        // Протокольная ошибка на невалидные параметры — тоже отказ, а не падение
        refused = true;
      }

      assert.ok(refused, `${tool.name}: некорректный аргумент не отклонён`);
      checked.push(tool.name);
    }

    assert.ok(checked.length > 0, "ожидаем инструменты с входными параметрами");
  });

  it("после отказов сервер остаётся живым", async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    for (const tool of tools) {
      const args = brokenArgs(tool.inputSchema as JsonSchema | undefined);
      if (!args) continue;
      try {
        await client.callTool({ name: tool.name, arguments: args });
      } catch {
        // отказ ожидаем
      }
    }

    const after = await client.listTools();
    assert.equal(after.tools.length, tools.length);
  });
});
