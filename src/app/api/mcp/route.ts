import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateMcpRequest } from "@/mcp/auth";
import { createMcpServer } from "@/mcp/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function unauthorized(): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32001,
        message:
          "Unauthorized: нужен заголовок Authorization: Bearer mgmcp_<токен>",
      },
      id: null,
    }),
    {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate": 'Bearer realm="meingym-mcp"',
      },
    },
  );
}

async function handle(request: Request): Promise<Response> {
  const ctx = await authenticateMcpRequest(request);
  if (!ctx) return unauthorized();

  // stateless: сессия не хранится, сервер и транспорт живут один запрос
  const server = createMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);

  return transport.handleRequest(request, {
    authInfo: {
      token: "",
      clientId: ctx.userId,
      scopes: [...ctx.scopes],
    },
  });
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
