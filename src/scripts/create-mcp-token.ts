#!/usr/bin/env node

import { prisma } from "@/tools/db";
import { issueMcpToken } from "@/mcp/tokens";
import dotenv from "dotenv";

dotenv.config({
  path: ".env.local",
});

const USAGE = `Использование:
  npm run create-mcp-token -- <email> [--name <название>] [--write] [--days <N> | --never]

Примеры:
  npm run create-mcp-token -- user@example.com
  npm run create-mcp-token -- user@example.com --name "Qoder" --write --days 90
  npm run create-mcp-token -- user@example.com --name "Скрипт" --never`;

const DEFAULT_NAME = "MCP";
const DEFAULT_DAYS = 90;

type Args = {
  email: string;
  name: string;
  scopes: string[];
  expiresInDays: number | null;
};

export function parseArgs(argv: string[]): Args {
  let email: string | null = null;
  let name = DEFAULT_NAME;
  let write = false;
  let days: number | null = DEFAULT_DAYS;
  let daysProvided = false;
  let never = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--name") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error(`Не указано название токена\n\n${USAGE}`);
      }
      name = value;
    } else if (arg === "--write") {
      write = true;
    } else if (arg === "--never") {
      never = true;
    } else if (arg === "--days") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`Срок жизни должен быть целым числом дней\n\n${USAGE}`);
      }
      days = value;
      daysProvided = true;
    } else if (arg.startsWith("--")) {
      throw new Error(`Неизвестный аргумент: ${arg}\n\n${USAGE}`);
    } else if (email === null) {
      email = arg;
    } else {
      throw new Error(`Лишний аргумент: ${arg}\n\n${USAGE}`);
    }
  }

  if (email === null) {
    throw new Error(`Не указан email пользователя\n\n${USAGE}`);
  }
  if (never && daysProvided) {
    throw new Error(`--days и --never несовместимы\n\n${USAGE}`);
  }

  return {
    email,
    name,
    scopes: write ? ["read", "write"] : ["read"],
    expiresInDays: never ? null : days,
  };
}

async function createMcpToken() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }

  const args = parseArgs(argv);

  const user = await prisma.user.findUnique({
    where: { email: args.email },
    select: { id: true, email: true },
  });

  if (!user) {
    throw new Error(`Пользователь с таким email не найден: ${args.email}`);
  }

  const issued = await issueMcpToken({
    userId: user.id,
    name: args.name,
    scopes: args.scopes,
    expiresInDays: args.expiresInDays,
  });

  console.log("Токен выпущен. Полный токен показывается один раз — сохраните его.");
  console.log("");
  console.log(`  Токен:    ${issued.token}`);
  console.log(`  Права:    ${issued.scopes.join(", ")}`);
  console.log(
    `  Срок:     ${
      issued.expiresAt ? issued.expiresAt.toISOString() : "бессрочный"
    }`,
  );
  console.log(`  Эндпоинт: /api/mcp`);
  console.log("");
  console.log(`  Authorization: Bearer ${issued.token}`);
}

createMcpToken()
  .then(() => {
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
