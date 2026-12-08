import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TOKEN_ENV_VAR,
  TOKEN_PLACEHOLDER,
  URL_PLACEHOLDER,
  buildClients,
} from "@/app/mcp-connect/clients";

const URL = "https://meingym.example/api/mcp";
const TOKEN = "mgmcp_" + "a".repeat(64);

describe("инструкции по подключению MCP-клиентов", () => {
  const clients = buildClients({ url: URL, token: TOKEN });

  it("у каждого клиента есть name, target, хотя бы один сниппет и проверка", () => {
    assert.ok(clients.length >= 5);
    for (const client of clients) {
      assert.ok(client.id && client.name && client.target, client.id);
      assert.ok(client.snippets.length > 0, client.id);
      assert.ok(client.check.length > 0, client.id);
      for (const snippet of client.snippets) {
        assert.ok(snippet.title, `${client.id}: заголовок сниппета`);
        assert.ok(snippet.code.trim().length > 0, `${client.id}: ${snippet.title}`);
        assert.ok(!snippet.code.includes("\t"), `${client.id}: табы вместо пробелов`);
        if (snippet.lang === "bash") {
          for (const line of snippet.code.split("\n")) {
            assert.ok(
              line.length <= 110,
              `${client.id}: ${snippet.title} — строка длиннее 110 символов: ${line}`,
            );
          }
        }
      }
    }
  });

  it("идентификаторы клиентов не повторяются", () => {
    const ids = clients.map((client) => client.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("адрес сервера и токен подставляются в примеры каждого клиента", () => {
    for (const client of clients) {
      const codes = client.snippets.map((snippet) => snippet.code);
      assert.ok(
        codes.some((code) => code.includes(URL)),
        `${client.id}: нет адреса сервера`,
      );
      assert.ok(
        codes.some((code) => code.includes(TOKEN)),
        `${client.id}: нет токена`,
      );
    }
  });

  it("json-конфиги разбираются и описывают сервер meingym", () => {
    for (const client of clients) {
      for (const snippet of client.snippets) {
        if (snippet.lang === "bash" || snippet.lang === "toml") continue;
        const parsed = JSON.parse(snippet.code) as Record<string, any>;
        const entry =
          parsed.mcpServers?.meingym ?? parsed.mcp?.servers?.meingym;
        assert.ok(entry, `${client.id}: нет записи meingym`);
        if (entry.command) {
          assert.ok(entry.args.includes(URL), `${client.id}: адрес в args`);
          assert.equal(entry.env[TOKEN_ENV_VAR], TOKEN);
          const at = entry.args.indexOf("--header");
          assert.match(
            entry.args[at + 1],
            /^Authorization: Bearer \$\{MEINGYM_MCP_TOKEN\}$/,
          );
        } else {
          assert.equal(entry.url ?? entry.httpUrl, URL);
          assert.equal(entry.headers.Authorization, `Bearer ${TOKEN}`);
        }
      }
    }
  });

  it("без токена в примерах остаётся заглушка, а не пустое значение", () => {
    const empty = buildClients({ url: "", token: "" });
    const all = empty
      .flatMap((client) => client.snippets.map((snippet) => snippet.code))
      .join("\n");
    assert.ok(all.includes(TOKEN_PLACEHOLDER));
    assert.ok(all.includes(URL_PLACEHOLDER));
  });

  it("codex ждёт имя переменной окружения, а не значение токена", () => {
    const codex = clients.find((client) => client.id === "codex");
    assert.ok(codex);
    const toml = codex.snippets.find((snippet) => snippet.lang === "toml");
    assert.ok(toml);
    assert.ok(toml.code.includes(`bearer_token_env_var = "${TOKEN_ENV_VAR}"`));
    assert.ok(!toml.code.includes(TOKEN));
  });

  it("gemini использует httpUrl, а не url для streamable http", () => {
    const gemini = clients.find((client) => client.id === "gemini-cli");
    const json = gemini?.snippets.find((snippet) => snippet.lang === "json");
    assert.ok(json);
    const entry = JSON.parse(json.code).mcpServers.meingym;
    assert.equal(entry.httpUrl, URL);
    assert.equal(entry.url, undefined);
  });

  it("opencode отключает oauth, mcp-remote — oauth и sse", () => {
    const opencode = clients.find((client) => client.id === "opencode");
    const config = opencode?.snippets[0];
    assert.equal(JSON.parse(config!.code).mcp.servers.meingym.oauth, false);

    const other = clients.find((client) => client.id === "other");
    const bridge = other?.snippets[0];
    const args = JSON.parse(bridge!.code).mcpServers.meingym.args;
    assert.ok(args.includes("--no-oauth"));
    assert.ok(args.includes("http-only"));
  });
});
