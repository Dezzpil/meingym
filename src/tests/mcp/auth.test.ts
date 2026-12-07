import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MCP_TOKEN_PREFIX,
  extractBearerToken,
  generateMcpToken,
  hasScope,
  hashMcpToken,
  isMcpTokenFormat,
  isTokenUsable,
  normalizeScopes,
  type McpAuthContext,
} from "@/mcp/auth";

describe("выпуск и хэш токена", () => {
  it("токен начинается с префикса и проходит проверку формата", () => {
    const { token } = generateMcpToken();
    assert.ok(token.startsWith(MCP_TOKEN_PREFIX));
    assert.equal(isMcpTokenFormat(token), true);
  });

  it("хэш — sha256 в hex и не равен самому токену", () => {
    const { token, tokenHash } = generateMcpToken();
    assert.equal(tokenHash, hashMcpToken(token));
    assert.notEqual(tokenHash, token);
    assert.match(tokenHash, /^[0-9a-f]{64}$/);
  });

  it("одинаковый токен даёт одинаковый хэш", () => {
    const { token } = generateMcpToken();
    assert.equal(hashMcpToken(token), hashMcpToken(token));
  });

  it("чужой формат отклоняется", () => {
    assert.equal(isMcpTokenFormat("abc"), false);
    assert.equal(isMcpTokenFormat(MCP_TOKEN_PREFIX), false);
    assert.equal(isMcpTokenFormat("sk_live_" + "a".repeat(64)), false);
  });
});

describe("разбор заголовка Authorization", () => {
  it("достаёт токен из Bearer", () => {
    assert.equal(extractBearerToken("Bearer mgmcp_abc"), "mgmcp_abc");
    assert.equal(extractBearerToken("bearer mgmcp_abc"), "mgmcp_abc");
  });

  it("отклоняет пустой, неполный и чужой заголовок", () => {
    assert.equal(extractBearerToken(null), null);
    assert.equal(extractBearerToken(""), null);
    assert.equal(extractBearerToken("mgmcp_abc"), null);
    assert.equal(extractBearerToken("Basic abc"), null);
    assert.equal(extractBearerToken("Bearer"), null);
  });
});

describe("scope'ы", () => {
  it("оставляет только известные значения в фиксированном порядке", () => {
    assert.deepEqual(normalizeScopes(["write", "read"]), ["read", "write"]);
    assert.deepEqual(normalizeScopes(["admin"]), []);
    assert.deepEqual(normalizeScopes([]), []);
  });

  it("write не выдаётся токену только на чтение", () => {
    const ctx: McpAuthContext = {
      tokenId: 1,
      userId: "u1",
      scopes: normalizeScopes(["read"]),
    };
    assert.equal(hasScope(ctx, "read"), true);
    assert.equal(hasScope(ctx, "write"), false);
  });
});

describe("срок жизни и отзыв", () => {
  const now = new Date("2026-12-04T10:00:00Z");

  it("действующий токен без ограничений пригоден", () => {
    assert.equal(isTokenUsable({ expiresAt: null, revokedAt: null }, now), true);
  });

  it("отозванный токен непригоден", () => {
    assert.equal(
      isTokenUsable({ expiresAt: null, revokedAt: new Date(now) }, now),
      false,
    );
  });

  it("просроченный токен непригоден", () => {
    assert.equal(
      isTokenUsable(
        { expiresAt: new Date("2026-12-01T00:00:00Z"), revokedAt: null },
        now,
      ),
      false,
    );
  });

  it("токен с будущим сроком пригоден", () => {
    assert.equal(
      isTokenUsable(
        { expiresAt: new Date("2027-01-01T00:00:00Z"), revokedAt: null },
        now,
      ),
      true,
    );
  });
});
