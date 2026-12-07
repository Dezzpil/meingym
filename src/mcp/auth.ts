import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/tools/db";

export const MCP_TOKEN_PREFIX = "mgmcp_";
export const MCP_SCOPES = ["read", "write"] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export type McpAuthContext = {
  tokenId: number;
  userId: string;
  scopes: McpScope[];
};

export function hashMcpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Выпустить новый токен: наружу отдаётся только при создании, в БД лежит хэш. */
export function generateMcpToken(): { token: string; tokenHash: string } {
  const token = MCP_TOKEN_PREFIX + randomBytes(32).toString("hex");
  return { token, tokenHash: hashMcpToken(token) };
}

export function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const parts = header.split(" ");
  if (parts.length !== 2) return null;
  if (parts[0].toLowerCase() !== "bearer") return null;
  return parts[1] || null;
}

export function isMcpTokenFormat(token: string): boolean {
  return (
    token.startsWith(MCP_TOKEN_PREFIX) &&
    token.length >= MCP_TOKEN_PREFIX.length + 32
  );
}

/** Неизвестные значения отбрасываются, порядок фиксирован. */
export function normalizeScopes(raw: string[]): McpScope[] {
  return MCP_SCOPES.filter((scope) => raw.includes(scope));
}

export function hasScope(ctx: McpAuthContext, scope: McpScope): boolean {
  return ctx.scopes.includes(scope);
}

export function isTokenUsable(
  token: { expiresAt: Date | null; revokedAt: Date | null },
  now: Date,
): boolean {
  if (token.revokedAt) return false;
  if (token.expiresAt && token.expiresAt.getTime() <= now.getTime()) {
    return false;
  }
  return true;
}

export async function authenticateMcpRequest(
  request: Request,
  now: Date = new Date(),
): Promise<McpAuthContext | null> {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (!token || !isMcpTokenFormat(token)) return null;

  const found = await prisma.mcpToken.findUnique({
    where: { tokenHash: hashMcpToken(token) },
    select: {
      id: true,
      userId: true,
      scopes: true,
      expiresAt: true,
      revokedAt: true,
    },
  });
  if (!found || !isTokenUsable(found, now)) return null;

  await prisma.mcpToken.update({
    where: { id: found.id },
    data: { lastUsedAt: now },
  });

  return {
    tokenId: found.id,
    userId: found.userId,
    scopes: normalizeScopes(found.scopes),
  };
}
