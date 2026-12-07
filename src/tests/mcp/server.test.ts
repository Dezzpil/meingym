import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "@/mcp/server";
import type { McpAuthContext } from "@/mcp/auth";

const ctx: McpAuthContext = {
  tokenId: 1,
  userId: "u1",
  scopes: ["read"],
};

async function connect() {
  const server = createMcpServer(ctx);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe("MCP-сервер", () => {
  it("отвечает на initialize и отдаёт инструкции", async () => {
    const client = await connect();
    assert.equal(client.getServerVersion()?.name, "meingym");
  });

  it("регистрирует инструмент get_profile", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const profile = tools.find((tool) => tool.name === "get_profile");
    assert.ok(profile, "get_profile не зарегистрирован");
    assert.ok(profile.description && profile.description.length > 0);
  });

  it("инструмент чтения помечен как не меняющий данные", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const profile = tools.find((tool) => tool.name === "get_profile");
    assert.equal(profile?.annotations?.readOnlyHint, true);
  });
});
