export const TOKEN_PLACEHOLDER = 'mgmcp_ВАШ_ТОКЕН';
export const URL_PLACEHOLDER = 'https://<домен>/api/mcp';
export const TOKEN_ENV_VAR = 'MEINGYM_MCP_TOKEN';

export type SnippetLang = 'bash' | 'json' | 'toml' | 'jsonc';

export interface McpSnippet {
  title: string;
  lang: SnippetLang;
  code: string;
}

export interface McpClientGuide {
  id: string;
  name: string;
  kind: string;
  target: string;
  snippets: McpSnippet[];
  check: string[];
  notes: string[];
}

export interface McpGuideParams {
  url: string;
  token: string;
}

function jsonBlock(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Конфиг формата mcpServers: общий для Claude Code, Cursor, Qoder и других клиентов. */
function mcpServersJson(entry: Record<string, unknown>): string {
  return jsonBlock({ mcpServers: { meingym: entry } });
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function buildClients(params: McpGuideParams): McpClientGuide[] {
  const url = params.url.trim() || URL_PLACEHOLDER;
  const token = params.token.trim() || TOKEN_PLACEHOLDER;
  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      kind: 'терминальный агент Anthropic',
      target: 'команда `claude mcp add` или файл `~/.claude.json` / `.mcp.json` проекта',
      snippets: [
        {
          title: 'Одной командой',
          lang: 'bash',
          code: `claude mcp add --transport http meingym \\
  ${url} \\
  --header "Authorization: Bearer ${token}" \\
  --scope user`,
        },
        {
          title: 'Файл .mcp.json в корне проекта',
          lang: 'json',
          code: mcpServersJson({
            url,
            type: 'http',
            headers: bearer(token),
          }),
        },
      ],
      check: [
        'claude mcp list — строка meingym со статусом `✔ Connected`',
        'в сессии команда /mcp: у сервера видно число инструментов',
      ],
      notes: [
        'Поле `type` обязательно: запись с `url` без `type` Claude Code читает как stdio-сервер и пропускает её.',
        'Вместо `http` принимается `streamable-http` — как в спецификации MCP.',
        '`--scope project` кладёт конфиг в `.mcp.json`, который обычно попадает в git; для токена используйте `--scope user`.',
      ],
    },
    {
      id: 'codex',
      name: 'Codex',
      kind: 'CLI и IDE от OpenAI',
      target: 'команда `codex mcp add` или файл `~/.codex/config.toml`',
      snippets: [
        {
          title: 'Одной командой',
          lang: 'bash',
          code: `codex mcp add meingym --url ${url} --bearer-token-env-var ${TOKEN_ENV_VAR}`,
        },
        {
          title: 'Файл ~/.codex/config.toml',
          lang: 'toml',
          code: `[mcp_servers.meingym]
url = "${url}"
bearer_token_env_var = "${TOKEN_ENV_VAR}"`,
        },
        {
          title: 'Переменная окружения с токеном',
          lang: 'bash',
          code: `export ${TOKEN_ENV_VAR}="${token}"`,
        },
      ],
      check: [
        'codex mcp list — сервер в таблице, колонка Bearer Token Env Var заполнена',
        'codex mcp get meingym — детали подключения',
      ],
      notes: [
        '`bearer_token_env_var` — имя переменной окружения, а не сам токен. Если положить туда значение токена, Codex будет искать переменную с таким именем, не найдёт её и уйдёт в запрос без Authorization.',
        'Статический заголовок вместо переменной: `http_headers = { Authorization = "Bearer <токен>" }` в том же `[mcp_servers.meingym]`.',
        'OAuth-вход не нужен: сервер проверяет MCP-токен, а не токен авторизации.',
      ],
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      kind: 'терминальный агент Google',
      target: 'команда `gemini mcp add` или файл `~/.gemini/settings.json`',
      snippets: [
        {
          title: 'Одной командой',
          lang: 'bash',
          code: `gemini mcp add --transport http --scope user meingym \\
  ${url} \\
  --header "Authorization: Bearer ${token}"`,
        },
        {
          title: 'Файл ~/.gemini/settings.json',
          lang: 'json',
          code: jsonBlock({
            mcpServers: {
              meingym: {
                httpUrl: url,
                headers: { Authorization: `Bearer ${token}` },
                timeout: 30000,
              },
            },
          }),
        },
      ],
      check: [
        'gemini mcp list — `✓ meingym: … (http) - Connected`',
        'в сессии команда /mcp: список инструментов сервера',
      ],
      notes: [
        'Для Streamable HTTP ключ — `httpUrl`. Ключ `url` Gemini CLI читает как SSE-эндпоинт, и подключение не состоится.',
        'В env и headers подставляются переменные окружения в форме `$VAR` или `${VAR}`.',
      ],
    },
    {
      id: 'qoder',
      name: 'Qoder',
      kind: 'IDE-агент',
      target: 'настройки MCP — конфигурация сервера в пользовательском контуре',
      snippets: [
        {
          title: 'Конфигурация MCP-сервера',
          lang: 'json',
          code: mcpServersJson({
            url,
            type: 'http',
            headers: bearer(token),
          }),
        },
      ],
      check: [
        'в списке MCP-серверов у meingym статус «подключён» и видно 36 инструментов',
        'первым делом — get_profile или ресурс meingym://glossary',
      ],
      notes: [
        'Добавляйте сервер в пользовательский контур, а не в `.mcp.json` проекта: токен не попадёт в репозиторий и в историю git.',
        '`type: "http"` обязателен — без него запись считается локальным stdio-сервером.',
      ],
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      kind: 'терминальный агент с Code Mode',
      target: 'файл `opencode.json` в проекте или `~/.config/opencode/opencode.json` глобально',
      snippets: [
        {
          title: 'Файл opencode.json',
          lang: 'jsonc',
          code: jsonBlock({
            $schema: 'https://opencode.ai/config.json',
            mcp: {
              servers: {
                meingym: {
                  type: 'remote',
                  url,
                  oauth: false,
                  headers: { Authorization: `Bearer ${token}` },
                },
              },
            },
          }),
        },
      ],
      check: [
        'opencode mcp list — `✓ meingym connected`',
        'в сессии команда /mcps: сервер и число инструментов',
      ],
      notes: [
        '`oauth: false` обязателен: удалённые серверы по умолчанию считаются OAuth-ными, и OpenCode попытается войти через браузер вместо заголовка с MCP-токеном.',
        'Токен можно вынести из файла: `Bearer {env:MEINGYM_MCP_TOKEN}` — подстановка переменных окружения работает и в headers.',
        'Серверы лежат под `mcp.servers`, а не прямо под `mcp`.',
      ],
    },
    {
      id: 'cursor',
      name: 'Cursor',
      kind: 'IDE-агент',
      target: 'файл `.cursor/mcp.json` в проекте или `~/.cursor/mcp.json` глобально',
      snippets: [
        {
          title: 'Файл .cursor/mcp.json',
          lang: 'json',
          code: mcpServersJson({ url, headers: bearer(token) }),
        },
      ],
      check: [
        'Cursor Settings → MCP: у meingym статус подключён и виден список инструментов',
        'в чате агент вызывает list_trainings или get_profile',
      ],
      notes: [
        'Формат — общий mcpServers: url и headers, транспорт определяётся по url.',
        'Если пробелы в args ломаются при вызове npx (известный баг Cursor), используйте мост на вкладке «Другие клиенты» с формой `Authorization:${AUTH_HEADER}` — без пробела вокруг двоеточия.',
      ],
    },
    {
      id: 'other',
      name: 'Другие клиенты',
      kind: 'stdio-клиенты, свой агент, скрипт',
      target: 'stdio-мост `mcp-remote` или прямой HTTP-запрос',
      snippets: [
        {
          title: 'Мост для клиента без Streamable HTTP',
          lang: 'json',
          code: jsonBlock({
            mcpServers: {
              meingym: {
                command: 'npx',
                args: [
                  '-y',
                  'mcp-remote@latest',
                  url,
                  '--header',
                  `Authorization: Bearer \${${TOKEN_ENV_VAR}}`,
                  '--no-oauth',
                  '--transport',
                  'http-only',
                ],
                env: { [TOKEN_ENV_VAR]: token },
              },
            },
          }),
        },
        {
          title: 'Проверка одним запросом',
          lang: 'bash',
          code: `export MEINGYM_MCP_URL="${url}"
export ${TOKEN_ENV_VAR}="${token}"

curl -sS -X POST "$MEINGYM_MCP_URL" \\
  -H "Authorization: Bearer $${TOKEN_ENV_VAR}" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | head -c 300`,
        },
      ],
      check: [
        'в ответе — event: message и data: {"result":{"tools":[{"name":"get_profile"… — токен принят',
        '401 с заголовком `WWW-Authenticate: Bearer realm="meingym-mcp"` — заголовок не подставился или токен отозван',
      ],
      notes: [
        'Серверу нужны три вещи: адрес /api/mcp, транспорт MCP Streamable HTTP (POST) и заголовок Authorization: Bearer mgmcp_…',
        '`--no-oauth` отключает попытку войти через браузер: сервер отвечает 401 на плохой токен, а OAuth-флоу не предлагает.',
        '`--transport http-only` фиксирует Streamable HTTP и не даёт мосту уйти в SSE.',
        'При отладке сравнивают вывод curl с логом клиента: формат ответа у моста и у клиента может различаться.',
      ],
    },
  ];
}

export const CONNECTION_FACTS: { label: string; value: string }[] = [
  {
    label: 'Адрес',
    value: 'endpoint /api/mcp на домене приложения, транспорт MCP Streamable HTTP (POST)',
  },
  {
    label: 'Аутентификация',
    value: 'заголовок `Authorization: Bearer mgmcp_…`; токен выпускается на странице MCP-токены',
  },
  {
    label: 'Права',
    value: '`read` есть у любого токена, инструменты записи требуют `write`',
  },
  {
    label: 'Сессии',
    value: 'нет: сервер stateless, каждый запрос самодостаточен',
  },
];

export const TROUBLESHOOTING: { symptom: string; cause: string; fix: string }[] =
  [
    {
      symptom: '401 «Требуется действительный MCP-токен»',
      cause: 'Заголовок не дошёл, токен отозван или срок его истёк',
      fix: 'Проверить подключение curl-запросом ниже, затем статус токена на странице MCP-токены',
    },
    {
      symptom: 'Подключается, но инструментов мало',
      cause: 'Токен выпущен только с правом чтения',
      fix: 'Выпустить токен с «Запись» и заменить значение в конфиге клиента',
    },
    {
      symptom: 'Клиент открывает браузер для входа',
      cause: 'Клиент считает удалённый сервер OAuth-ным',
      fix: 'Отключить OAuth: `oauth: false` у OpenCode, `--no-oauth` у mcp-remote',
    },
    {
      symptom: 'Сервер со `url` игнорируется',
      cause: 'Не указан транспорт — клиент читает запись как stdio-сервер',
      fix: 'Добавить `"type": "http"` (Claude Code, Qoder) или `httpUrl` (Gemini CLI)',
    },
  ];
