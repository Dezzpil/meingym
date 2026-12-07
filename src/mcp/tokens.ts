import { prisma } from "@/tools/db";
import {
  generateMcpToken,
  isTokenUsable,
  normalizeScopes,
  type McpScope,
} from "@/mcp/auth";

const MS_IN_DAY = 24 * 60 * 60 * 1000;

export type McpTokenStatus = "active" | "expired" | "revoked";

export type IssueMcpTokenParams = {
  userId: string;
  name: string;
  scopes: string[];
  /** null — бессрочный токен */
  expiresInDays: number | null;
};

export type IssuedMcpToken = {
  id: number;
  name: string;
  /** Полный токен отдаётся только в момент выпуска, в БД лежит хэш */
  token: string;
  scopes: McpScope[];
  expiresAt: Date | null;
};

export function resolveMcpTokenStatus(
  token: { expiresAt: Date | null; revokedAt: Date | null },
  now: Date = new Date(),
): McpTokenStatus {
  if (token.revokedAt) return "revoked";
  return isTokenUsable(token, now) ? "active" : "expired";
}

/** Список токенов пользователя; хэш токена наружу не отдаётся. */
export async function listMcpTokens(userId: string) {
  return prisma.mcpToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      scopes: true,
      createdAt: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
    },
  });
}

export async function issueMcpToken(
  params: IssueMcpTokenParams,
): Promise<IssuedMcpToken> {
  const { token, tokenHash } = generateMcpToken();
  // read выдаётся всегда, неизвестные scope отбрасываются
  const scopes = normalizeScopes(["read", ...params.scopes]);
  const expiresAt = params.expiresInDays
    ? new Date(Date.now() + params.expiresInDays * MS_IN_DAY)
    : null;

  const created = await prisma.mcpToken.create({
    data: { userId: params.userId, name: params.name, tokenHash, scopes, expiresAt },
    select: { id: true, name: true, scopes: true, expiresAt: true },
  });

  return { ...created, token, scopes: normalizeScopes(created.scopes) };
}

/** Отзыв токена: проставляем revokedAt, запись остаётся в истории. */
export async function revokeMcpToken(params: {
  userId: string;
  tokenId: number;
}): Promise<void> {
  const found = await prisma.mcpToken.findFirst({
    where: { id: params.tokenId, userId: params.userId },
    select: { id: true, revokedAt: true },
  });
  if (!found) throw new Error("Токен не найден");
  if (found.revokedAt) return;

  await prisma.mcpToken.update({
    where: { id: found.id },
    data: { revokedAt: new Date() },
  });
}
