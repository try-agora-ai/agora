import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyMigrations } from "@agora/domain";
import { urlForDatabase } from "@agora/domain/testing";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { scratchDb, templateDb, workerDb, workerIds } from "./constants.ts";

declare module "vitest" {
  export interface ProvidedContext {
    scope: string;
    adminUrl: string;
    redisUrl: string;
  }
}

const HOW_TO = "Copie .env.example para .env e rode: docker compose up -d --wait postgres redis";

/**
 * Roda uma vez por execução, no processo principal do Vitest: cria um banco modelo com as
 * migrations reais e copia um banco por worker.
 */
export default async function setup(project: TestProject): Promise<void> {
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile); // não sobrescreve o que já está no ambiente

  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
  const redisUrl = process.env.TEST_REDIS_URL;
  if (!adminUrl) throw new Error(`TEST_DATABASE_ADMIN_URL ausente. ${HOW_TO}`);
  if (!redisUrl) throw new Error(`TEST_REDIS_URL ausente. ${HOW_TO}`);

  const scope = project.name;
  if (!/^[a-z]+$/.test(scope)) throw new Error(`Nome de projeto do Vitest inválido para banco de teste: "${scope}"`);

  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(`Postgres de teste fora do ar. ${HOW_TO}`, { cause: error });
  }
  try {
    const stale = [templateDb(scope), ...workerIds().flatMap((id) => [workerDb(scope, id), scratchDb(scope, id)])];
    for (const name of stale) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); // nomes são constantes
    }
    await admin.query(`CREATE DATABASE ${templateDb(scope)}`);
    // Abre e fecha a própria conexão: com uma conexão aberta no modelo, a cópia falha.
    await applyMigrations({ databaseUrl: urlForDatabase(adminUrl, templateDb(scope)) });
    for (const id of workerIds()) {
      await admin.query(`CREATE DATABASE ${workerDb(scope, id)} TEMPLATE ${templateDb(scope)}`);
    }
  } finally {
    await admin.end();
  }

  project.provide("scope", scope);
  project.provide("adminUrl", adminUrl);
  project.provide("redisUrl", redisUrl);
}
