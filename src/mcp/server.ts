import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpAuthContext } from "@/mcp/auth";
import { registerProfileTools } from "@/mcp/tools/read/profile";
import { registerTrainingTools } from "@/mcp/tools/read/trainings";
import { registerAnalyticsTools } from "@/mcp/tools/read/analytics";
import { registerWellnessTools } from "@/mcp/tools/read/wellness";
import { registerExerciseTools } from "@/mcp/tools/read/exercises";
import { registerSimulationTools } from "@/mcp/tools/read/simulation";
import { registerDetectorTools } from "@/mcp/tools/read/detectors";
import { registerWeeklyLoadTools } from "@/mcp/tools/read/weeklyLoad";
import { registerDigestTools } from "@/mcp/tools/read/digest";
import { registerWriteTools } from "@/mcp/tools/write";
import { registerResources } from "@/mcp/resources";
import { registerPrompts } from "@/mcp/prompts";

/**
 * Сборка MCP-сервера под конкретный токен: инструменты, ресурсы и промпты
 * получают контекст пользователя и scope'ы через замыкание.
 */
export function createMcpServer(ctx: McpAuthContext): McpServer {
  const server = new McpServer(
    { name: "meingym", version: "1.0.0" },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions:
        "MeinGym — планирование и аналитика тренировок. Сначала читай данные инструментами чтения, " +
        "потом проверяй план через preview_training и validate_plan, и только затем записывай. " +
        "Числа метрик описаны в ресурсе meingym://glossary.",
    },
  );

  // Чтение
  registerProfileTools(server, ctx);
  registerTrainingTools(server, ctx);
  registerAnalyticsTools(server, ctx);
  registerWellnessTools(server, ctx);
  registerExerciseTools(server, ctx);
  registerDetectorTools(server, ctx);
  registerWeeklyLoadTools(server, ctx);
  registerDigestTools(server, ctx);

  // Симуляция без записи в базу
  registerSimulationTools(server, ctx);

  // Запись — каждый инструмент сам проверяет scope write
  registerWriteTools(server, ctx);

  // Ресурсы: профиль, текущий период, глоссарий метрик, карточки упражнений
  registerResources(server, ctx);

  // Промпты: готовые сценарии анализа и планирования
  registerPrompts(server, ctx);

  return server;
}
