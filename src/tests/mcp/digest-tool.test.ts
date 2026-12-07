import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpAuthContext } from "@/mcp/auth";
import {
  MAX_DIGEST_WEEKS,
  registerDigestTools,
} from "@/mcp/tools/read/digest";

const ctx: McpAuthContext = {
  tokenId: 1,
  userId: "u1",
  scopes: ["read"],
};

async function connect() {
  const server = new McpServer(
    { name: "meingym-digest-test", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  registerDigestTools(server, ctx);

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
  return (content ?? [])
    .map((item) => item.text ?? "")
    .join("\n");
}

describe("инструмент get_weekly_digest", () => {
  it("регистрируется на сервере", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const digest = tools.find((tool) => tool.name === "get_weekly_digest");
    assert.ok(digest, "get_weekly_digest не зарегистрирован");
    assert.ok(digest.description && digest.description.length > 0);
  });

  it("помечен как чтение и не выходит во внешний мир", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const digest = tools.find((tool) => tool.name === "get_weekly_digest");
    assert.equal(digest?.annotations?.readOnlyHint, true);
    assert.equal(digest?.annotations?.openWorldHint, false);
  });

  it("принимает weekStart и weeks", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const digest = tools.find((tool) => tool.name === "get_weekly_digest");
    const properties = digest?.inputSchema?.properties as
      | Record<string, unknown>
      | undefined;
    assert.ok(properties, "у инструмента нет схемы входа");
    assert.ok("weekStart" in properties);
    assert.ok("weeks" in properties);
  });

  it("отклоняет число недель больше лимита, не обращаясь к БД", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "get_weekly_digest",
      arguments: { weeks: MAX_DIGEST_WEEKS + 1 },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /weeks/);
  });

  it("отклоняет нулевое число недель", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "get_weekly_digest",
      arguments: { weeks: 0 },
    });
    assert.equal(result.isError, true);
  });

  it("отклоняет пустой weekStart", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "get_weekly_digest",
      arguments: { weekStart: "   " },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /weekStart/);
  });

  it("отклоняет нераспознанную дату", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "get_weekly_digest",
      arguments: { weekStart: "не дата" },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /Некорректная дата/);
  });
});
