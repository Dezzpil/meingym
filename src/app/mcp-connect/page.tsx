import Link from "next/link";
import {
  CONNECTION_FACTS,
  TROUBLESHOOTING,
} from "./clients";
import { inlineCode } from "./inline-code";
import McpConnectGuide from "./components/McpConnectGuide";

export const metadata = {
  title: "Подключение MCP-клиента — Me In Gym",
  description:
    "Как подключить Codex, Claude Code, Gemini CLI и других агентов к MCP-серверу MeinGym",
};

export default function McpConnectPage() {
  return (
    <>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
        <h1 className="h3 mb-0">Подключение MCP-клиента</h1>
        <Link className="btn btn-outline-primary" href="/mcp-tokens">
          MCP-токены
        </Link>
      </div>

      <p className="text-muted mb-4">
        MCP-сервер живёт внутри приложения, поэтому подключить агента — значит
        указать ему адрес, заголовок с токеном и транспорт. Ниже готовые конфиги
        для Codex, Claude Code, Gemini CLI, Qoder, OpenCode, Cursor и для
        клиентов, которые умеют только stdio.
      </p>

      <div className="card mb-4">
        <div className="card-body">
          <h2 className="h6 card-title">Общее для всех клиентов</h2>
          <dl className="mcp-facts">
            {CONNECTION_FACTS.map((fact) => (
              <div className="mcp-fact-row" key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{inlineCode(fact.value)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <McpConnectGuide />

      <div className="card mb-3">
        <div className="card-body">
          <h2 className="h6 card-title">Если не подключается</h2>
          <div className="table-responsive">
            <table className="table table-sm align-middle mcp-table mb-0">
              <thead>
                <tr>
                  <th scope="col">Признак</th>
                  <th scope="col">Причина</th>
                  <th scope="col">Что делать</th>
                </tr>
              </thead>
              <tbody>
                {TROUBLESHOOTING.map((row) => (
                  <tr key={row.symptom}>
                    <td className="small fw-medium">
                      {inlineCode(row.symptom)}
                    </td>
                    <td className="small text-secondary">
                      {inlineCode(row.cause)}
                    </td>
                    <td className="small">{inlineCode(row.fix)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <p className="text-muted small mb-0">
        Токен — это доступ к вашим тренировкам: выпускайте его с правом записи
        только тем агентам, которым это нужно, и отзывайте лишнее на странице{" "}
        <Link href="/mcp-tokens">MCP-токены</Link>. Полный список инструментов,
        ресурсов и принятых решений — в <code>docs/mcp-server.md</code> в
        репозитории и в ресурсе <code>meingym://glossary</code>.
      </p>
    </>
  );
}
