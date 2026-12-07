import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { prisma } from "@/tools/db";
import type { McpAuthContext } from "@/mcp/auth";
import { decimalToNumber, jsonResult } from "@/mcp/result";

/**
 * Профиль: цель, опыт, рост, последний вес тела и наборы оборудования.
 * Всё, что нужно агенту, чтобы понять, кому он строит план.
 */
export function registerProfileTools(server: McpServer, ctx: McpAuthContext) {
  server.registerTool(
    "get_profile",
    {
      title: "Профиль пользователя",
      description:
        "Профиль пользователя: цель, опыт, рост, последний записанный вес тела и наборы оборудования с ограничениями по весам.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const [user, info, weight, equipments] = await Promise.all([
        prisma.user.findUnique({
          where: { id: ctx.userId },
          select: { id: true, name: true, email: true, role: true },
        }),
        prisma.userInfo.findFirst({ where: { userId: ctx.userId } }),
        prisma.weight.findFirst({
          where: { userId: ctx.userId },
          orderBy: { createdAt: "desc" },
        }),
        prisma.equipment.findMany({
          where: { userId: ctx.userId },
          include: { Rigs: true, Requires: true },
          orderBy: [{ isDefault: "desc" }, { id: "asc" }],
        }),
      ]);

      return jsonResult({
        user,
        info,
        lastWeight: weight
          ? { value: weight.value, createdAt: weight.createdAt }
          : null,
        equipments: equipments.map((equipment) => ({
          id: equipment.id,
          name: equipment.name,
          isDefault: equipment.isDefault,
          rigs: equipment.Rigs.map((rig) => ({
            type: rig.type,
            minWeight: decimalToNumber(rig.minWeight),
            step: decimalToNumber(rig.step),
            maxWeight: decimalToNumber(rig.maxWeight),
          })),
          requires: equipment.Requires.map((require) => require.type),
        })),
      });
    },
  );
}
