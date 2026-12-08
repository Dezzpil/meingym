import Link from "next/link";
import moment from "moment";
import { getCurrentUserId } from "@/tools/auth";
import { listMcpTokens, resolveMcpTokenStatus } from "@/mcp/tokens";
import { DateFormat, TimeFormat } from "@/tools/dates";
import McpTokenForm from "./components/McpTokenForm";
import McpTokenRevokeButton from "./components/McpTokenRevokeButton";

export const dynamic = "force-dynamic";

const STATUS_LABELS = {
  active: "Активен",
  expired: "Срок истёк",
  revoked: "Отозван",
} as const;

const STATUS_BADGES = {
  active: "text-bg-success",
  expired: "text-bg-warning",
  revoked: "text-bg-secondary",
} as const;

const SCOPE_LABELS: Record<string, string> = {
  read: "чтение",
  write: "запись",
};

export default async function McpTokensPage() {
  const userId = await getCurrentUserId();
  const tokens = await listMcpTokens(userId);
  const now = new Date();

  return (
    <>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
        <h1 className="h3 mb-0">MCP-токены</h1>
        <div className="d-flex flex-wrap gap-2">
          <Link className="btn btn-outline-primary" href="/mcp-connect">
            Подключение клиентов
          </Link>
          <Link className="btn btn-outline-secondary" href="/digests">
            Еженедельные сводки
          </Link>
        </div>
      </div>

      <p className="text-muted">
        Персональные токены доступа для внешних агентов. Токен передаётся в
        заголовке <code>Authorization: Bearer mgmcp_…</code> на адрес{" "}
        <code>/api/mcp</code>. В базе хранится только хэш, поэтому выпущенный
        токен показывается один раз. Готовые конфиги для агентов — на странице{" "}
        <Link href="/mcp-connect">Подключение MCP-клиента</Link>.
      </p>

      <McpTokenForm />

      {tokens.length === 0 ? (
        <p className="text-muted">Пока нет ни одного токена</p>
      ) : (
        <div className="table-responsive">
          <table className="table align-middle">
            <thead>
              <tr>
                <th>Название</th>
                <th>Права</th>
                <th>Выпущен</th>
                <th>Срок жизни</th>
                <th>Статус</th>
                <th>Последнее использование</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => {
                const status = resolveMcpTokenStatus(token, now);
                return (
                  <tr key={token.id}>
                    <td>{token.name}</td>
                    <td>
                      <div className="d-flex flex-wrap gap-1">
                        {token.scopes.map((scope) => (
                          <span key={scope} className="badge text-bg-light">
                            {SCOPE_LABELS[scope] ?? scope}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>{moment(token.createdAt).format(DateFormat)}</td>
                    <td>
                      {token.expiresAt
                        ? moment(token.expiresAt).format(DateFormat)
                        : "бессрочно"}
                    </td>
                    <td>
                      <span className={`badge ${STATUS_BADGES[status]}`}>
                        {STATUS_LABELS[status]}
                      </span>
                    </td>
                    <td>
                      {token.lastUsedAt
                        ? `${moment(token.lastUsedAt).format(DateFormat)} ${moment(
                            token.lastUsedAt,
                          ).format(TimeFormat)}`
                        : "—"}
                    </td>
                    <td className="text-end">
                      {status === "active" && (
                        <McpTokenRevokeButton id={token.id} name={token.name} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
