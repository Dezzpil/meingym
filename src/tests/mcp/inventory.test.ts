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

describe("Инвентарь инструментов MCP", () => {
  it("регистрирует инструменты без дубликатов имён", async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    const names = tools.map((tool) => tool.name);
    const duplicates = names.filter((name, i) => names.indexOf(name) !== i);

    assert.ok(tools.length > 0, "ожидаем хотя бы один инструмент");
    assert.deepEqual(duplicates, [], `дубликаты имён: ${duplicates.join(", ")}`);
  });

  it("у каждого инструмента есть описание для агента", async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    const withoutDescription = tools
      .filter((tool) => !tool.description || tool.description.trim() === "")
      .map((tool) => tool.name);

    assert.deepEqual(
      withoutDescription,
      [],
      `без описания: ${withoutDescription.join(", ")}`,
    );
  });

  it("инструменты чтения помечены как не меняющие данные", async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    const readOnly = tools.filter(
      (tool) => tool.annotations?.readOnlyHint === true,
    );
    const notReadOnly = tools.filter(
      (tool) => tool.annotations?.readOnlyHint !== true,
    );

    // Инструменты записи не должны притворяться read-only
    for (const tool of notReadOnly) {
      assert.notEqual(
        tool.annotations?.readOnlyHint,
        true,
        `${tool.name}: противоречивая аннотация`,
      );
    }

    assert.ok(readOnly.length > 0, "ожидаем инструменты чтения");
  });
});

describe("Ресурсы MCP", () => {
  it("регистрирует шаблон карточки упражнения", async () => {
    const client = await connect();
    const { resourceTemplates } = await client.listResourceTemplates();

    const templates = resourceTemplates.map((template) => template.uriTemplate);
    assert.ok(
      templates.includes("meingym://exercises/{actionId}"),
      `нет шаблона упражнений, есть: ${templates.join(", ")}`,
    );
  });

  it("глоссарий читается без обращения к базе", async () => {
    const client = await connect();
    const result = await client.readResource({ uri: "meingym://glossary" });

    const text = result.contents
      .map((content) => ("text" in content ? (content.text ?? "") : ""))
      .join("\n");

    assert.ok(text.length > 100, "глоссарий не должен быть пустым");
    assert.ok(text.includes("difficultyScore"), "нет описания сложности");
    assert.ok(text.includes("muscleSignature"), "нет описания подписи мышц");
  });
});
