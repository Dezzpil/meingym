"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { useRouter } from "next/navigation";
import { handleMcpTokenIssue } from "@/app/mcp-tokens/actions";

type FormFields = {
  name: string;
  write: boolean;
  expiresInDays: string;
};

const EXPIRY_OPTIONS: { value: string; label: string }[] = [
  { value: "30", label: "30 дней" },
  { value: "90", label: "90 дней" },
  { value: "365", label: "1 год" },
  { value: "never", label: "Бессрочно" },
];

export default function McpTokenForm() {
  const router = useRouter();
  const form = useForm<FormFields>({
    defaultValues: { name: "", write: false, expiresInDays: "90" },
  });
  const [handling, setHandling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const submit = form.handleSubmit(async (data) => {
    setHandling(true);
    setError(null);
    setCopied(false);
    try {
      const result = await handleMcpTokenIssue({
        name: data.name,
        scopes: data.write ? ["read", "write"] : ["read"],
        expiresInDays:
          data.expiresInDays === "never" ? null : Number(data.expiresInDays),
      });
      if (result.ok) {
        setIssuedToken(result.token);
        form.reset();
        router.refresh();
      } else {
        setError(result.error);
      }
    } catch (e) {
      console.error(e);
      setError("Не удалось выпустить токен, попробуйте ещё раз");
    }
    setHandling(false);
  });

  const copy = async () => {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken);
      setCopied(true);
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="card mb-4">
      <div className="card-body">
        <h5 className="card-title">Выпустить токен</h5>
        <form onSubmit={submit}>
          <div className="mb-3">
            <label className="form-label" htmlFor="mcp-token-name">
              Название
            </label>
            <input
              id="mcp-token-name"
              className="form-control"
              type="text"
              placeholder="Например: Qoder на ноутбуке"
              {...form.register("name", { required: true })}
            />
          </div>

          <div className="mb-3 d-flex flex-column gap-2">
            <div className="form-check mb-0">
              <input
                className="form-check-input"
                type="checkbox"
                id="mcp-token-scope-read"
                checked
                disabled
                readOnly
              />
              <label className="form-check-label" htmlFor="mcp-token-scope-read">
                Чтение — доступно всегда
              </label>
            </div>
            <div className="form-check mb-0">
              <input
                className="form-check-input"
                type="checkbox"
                id="mcp-token-scope-write"
                {...form.register("write")}
              />
              <label
                className="form-check-label"
                htmlFor="mcp-token-scope-write"
              >
                Запись — разрешить создавать и менять тренировки
              </label>
            </div>
          </div>

          <div className="mb-3">
            <label className="form-label" htmlFor="mcp-token-expiry">
              Срок жизни
            </label>
            <select
              id="mcp-token-expiry"
              className="form-select"
              {...form.register("expiresInDays")}
            >
              {EXPIRY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={handling}
          >
            Выпустить
          </button>
          {error && <div className="alert alert-danger mt-3 mb-0">{error}</div>}
        </form>

        {issuedToken && (
          <div className="alert alert-warning mt-3 mb-0">
            <div className="fw-semibold mb-2">
              Токен показывается один раз — сохраните его сейчас, восстановить
              его потом нельзя, в базе хранится только хэш.
            </div>
            <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
              <code className="text-break">{issuedToken}</code>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={copy}
              >
                {copied ? "Скопировано" : "Скопировать"}
              </button>
            </div>
            <div className="small mb-2">
              Подключение MCP-клиента: адрес{" "}
              <code>{origin ? `${origin}/api/mcp` : "/api/mcp"}</code>, заголовок{" "}
              <code>Authorization: Bearer {issuedToken}</code>. Готовые конфиги
              для агентов — на странице{" "}
              <Link href="/mcp-connect">Подключение MCP-клиента</Link>.
            </div>
            <pre className="bg-body-tertiary rounded p-3 small mb-0 text-break">
              {JSON.stringify(
                {
                  mcpServers: {
                    meingym: {
                      type: "http",
                      url: origin ? `${origin}/api/mcp` : "/api/mcp",
                      headers: {
                        Authorization: `Bearer ${issuedToken}`,
                      },
                    },
                  },
                },
                null,
                2,
              )}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
