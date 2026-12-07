"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getCurrentUserId } from "@/tools/auth";
import { issueMcpToken, revokeMcpToken } from "@/mcp/tokens";
import { MCP_SCOPES } from "@/mcp/auth";

const IssueTokenFields = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Укажите название токена")
    .max(100, "Название не длиннее 100 символов"),
  scopes: z.array(z.enum(MCP_SCOPES)).min(1, "Нужен хотя бы scope read"),
  expiresInDays: z.number().int().positive().max(3650).nullable(),
});

export type IssueTokenFieldsType = z.infer<typeof IssueTokenFields>;

export type IssueTokenResult =
  | { ok: true; token: string }
  | { ok: false; error: string };

export async function handleMcpTokenIssue(
  data: IssueTokenFieldsType,
): Promise<IssueTokenResult> {
  const userId = await getCurrentUserId();
  const parsed = IssueTokenFields.safeParse(data);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Некорректные данные",
    };
  }

  try {
    const issued = await issueMcpToken({ userId, ...parsed.data });
    revalidatePath("/mcp-tokens");
    return { ok: true, token: issued.token };
  } catch (e) {
    console.error("Не удалось выпустить MCP-токен", e);
    return { ok: false, error: "Не удалось выпустить токен, попробуйте ещё раз" };
  }
}

export async function handleMcpTokenRevoke(id: number): Promise<void> {
  const userId = await getCurrentUserId();
  if (!Number.isInteger(id)) throw new Error("Некорректный идентификатор токена");

  await revokeMcpToken({ userId, tokenId: id });
  revalidatePath("/mcp-tokens");
}
