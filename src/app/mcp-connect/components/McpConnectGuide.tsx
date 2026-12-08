"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  TOKEN_PLACEHOLDER,
  URL_PLACEHOLDER,
  buildClients,
  type McpClientGuide,
} from "../clients";
import { inlineCode } from "../inline-code";
import CodeSnippet from "./CodeSnippet";

function Region({
  step,
  title,
  note,
  children,
}: {
  step: number;
  title: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section className="mcp-region p-3 p-md-4">
      <div className="mcp-region-head">
        <span className="mcp-region-step" aria-hidden="true">
          {step}
        </span>
        <h2 className="h6 mb-0">{title}</h2>
      </div>
      <p className="mcp-region-note">{note}</p>
      {children}
    </section>
  );
}

function ClientPane({ client }: { client: McpClientGuide }) {
  return (
    <div className="d-flex flex-column gap-4">
      <div>
        <div className="d-flex flex-wrap align-items-baseline gap-2">
          <h3 className="h5 mb-0">{client.name}</h3>
          <span className="small text-secondary">{client.kind}</span>
        </div>
        <p className="small mb-0 mt-2">
          <span className="text-secondary">Куда положить: </span>
          {inlineCode(client.target)}
        </p>
      </div>

      <div className="d-flex flex-column gap-3">
        {client.snippets.map((snippet) => (
          <CodeSnippet key={snippet.title} snippet={snippet} />
        ))}
      </div>

      <div>
        <h4 className="mcp-section-label">Проверить подключение</h4>
        <ul className="mcp-check-list">
          {client.check.map((line) => (
            <li key={line}>{inlineCode(line)}</li>
          ))}
        </ul>
      </div>

      {client.notes.length > 0 && (
        <div className="mcp-guide-notes">
          <h4 className="mcp-section-label">На что обратить внимание</h4>
          <ul className="mcp-note-list">
            {client.notes.map((note) => (
              <li key={note}>{inlineCode(note)}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function McpConnectGuide() {
  const [urlDraft, setUrlDraft] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [activeId, setActiveId] = useState("claude-code");

  useEffect(() => {
    setUrlDraft(`${window.location.origin}/api/mcp`);
  }, []);

  const clients = useMemo(
    () => buildClients({ url: urlDraft, token: tokenDraft }),
    [urlDraft, tokenDraft],
  );
  const active =
    clients.find((client) => client.id === activeId) ?? clients[0];

  return (
    <div className="card mb-4">
      <Region
        step={1}
        title="Параметры подключения"
        note="Адрес и токен подставляются в примеры ниже — в шаге 3."
      >
        <div className="d-flex flex-column flex-md-row gap-3">
          <div className="flex-grow-1">
            <label className="form-label small" htmlFor="mcp-guide-url">
              Адрес сервера
            </label>
            <input
              id="mcp-guide-url"
              className="form-control font-monospace"
              type="text"
              spellCheck={false}
              placeholder={URL_PLACEHOLDER}
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
            />
          </div>
          <div className="flex-grow-1">
            <label className="form-label small" htmlFor="mcp-guide-token">
              MCP-токен
            </label>
            <div className="d-flex gap-2">
              <input
                id="mcp-guide-token"
                className="form-control font-monospace"
                type={showToken ? "text" : "password"}
                spellCheck={false}
                autoComplete="off"
                placeholder={TOKEN_PLACEHOLDER}
                value={tokenDraft}
                onChange={(e) => setTokenDraft(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-outline-secondary text-nowrap"
                onClick={() => setShowToken((prev) => !prev)}
              >
                {showToken ? "Скрыть" : "Показать"}
              </button>
            </div>
          </div>
        </div>
        <p className="form-text mb-0">
          Подстановка идёт в браузере: значения никуда не отправляются и не
          сохраняются.
        </p>
      </Region>

      <Region
        step={2}
        title="Выберите агента"
        note="У каждого клиента своя форма конфига и своя проверка подключения."
      >
        <div
          className="nav nav-pills mcp-guide-nav gap-1"
          role="tablist"
          aria-label="MCP-клиенты"
        >
          {clients.map((client) => (
            <button
              key={client.id}
              type="button"
              role="tab"
              aria-selected={client.id === active.id}
              className={`nav-link ${client.id === active.id ? "active" : ""}`}
              onClick={() => setActiveId(client.id)}
            >
              {client.name}
            </button>
          ))}
        </div>
      </Region>

      <Region
        step={3}
        title="Скопируйте конфиг"
        note={`Фрагменты для клиента «${active.name}»: команда или файл, затем проверка.`}
      >
        <ClientPane client={active} />
      </Region>
    </div>
  );
}
