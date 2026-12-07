import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { POST } from "@/app/api/mcp/route";

function request(authorization?: string): Request {
  return new Request("http://localhost:3005/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      },
    }),
  });
}

describe("роут /api/mcp", () => {
  it("без заголовка Authorization отвечает 401", async () => {
    const response = await POST(request());
    assert.equal(response.status, 401);
    assert.match(
      response.headers.get("www-authenticate") ?? "",
      /^Bearer/,
      "должен быть вызов WWW-Authenticate",
    );
  });

  it("на 401 отдаёт JSON-RPC ошибку, а не HTML", async () => {
    const response = await POST(request());
    const body = await response.json();
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.error.code, -32001);
    assert.equal(body.id, null);
  });

  it("токен чужого формата отклоняется до похода в БД", async () => {
    const response = await POST(request("Bearer sk_live_" + "a".repeat(40)));
    assert.equal(response.status, 401);
  });

  it("заголовок без схемы Bearer отклоняется", async () => {
    const response = await POST(request("mgmcp_" + "a".repeat(64)));
    assert.equal(response.status, 401);
  });
});
