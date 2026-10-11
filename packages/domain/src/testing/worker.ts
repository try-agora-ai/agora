import { createClient } from "@redis/client";
import pg from "pg";
import { closeDb, createDb, type Db } from "../platform/db/create-db.ts";

/** O que o setup de integração (`tests/setup.integration.ts`) entrega a cada worker do Vitest. */
export type TestWorkerContext = {
  /** Banco exclusivo deste worker, criado a partir das migrations reais. */
  databaseUrl: string;
  /** Conexão administrativa, para criar bancos descartáveis. */
  adminUrl: string;
  /** Nome do banco descartável deste worker. */
  scratchDatabase: string;
  redisUrl: string;
  /** Prefixo deste worker para chaves e canais do Redis. */
  redisPrefix: string;
};

type TestWorker = TestWorkerContext & { db: Db };

let worker: TestWorker | undefined;

export function testWorker(): TestWorker {
  if (!worker) {
    throw new Error(
      "Teste de integração sem setup: o vitest.config do pacote precisa usar integrationTest() de tests/vitest.integration.ts",
    );
  }
  return worker;
}

export function initTestWorker(context: TestWorkerContext): void {
  for (const url of [context.databaseUrl, urlForDatabase(context.adminUrl, context.scratchDatabase)]) {
    const name = databaseName(url);
    if (!name.includes("_test_")) throw new Error(`Recusando rodar fora de banco de teste: ${name}`);
  }
  worker = { ...context, db: createDb({ url: context.databaseUrl, max: 10 }) };
}

export async function closeTestWorker(): Promise<void> {
  if (!worker) return;
  await closeDb(worker.db);
  worker = undefined;
}

/** Roda antes de cada teste: esvazia as tabelas da aplicação e as chaves do Redis deste worker. */
export async function resetTestWorker(): Promise<void> {
  const { db, redisUrl, redisPrefix } = testWorker();
  const client = await db.$client.connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' and tablename <> 'agora_migrations'",
    );
    if (rows.length > 0) {
      const tables = rows.map((row) => `"${row.tablename}"`).join(", ");
      await client.query("BEGIN");
      try {
        // Transação esquecida por um teste vira erro aqui, não travamento.
        await client.query("SET LOCAL lock_timeout = '2s'");
        await client.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    client.release();
  }
  await deleteRedisKeys(redisUrl, redisPrefix);
}

async function deleteRedisKeys(url: string, prefix: string): Promise<void> {
  const client = createClient({ url, socket: { reconnectStrategy: false } });
  client.on("error", () => undefined);
  await client.connect();
  try {
    for await (const keys of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 500 })) {
      if (keys.length > 0) await client.del(keys);
    }
  } finally {
    client.destroy();
  }
}

/** Cria (ou recria) o banco descartável deste worker, vazio, e devolve o endereço dele. */
export async function createScratchDatabase(): Promise<string> {
  const { adminUrl, scratchDatabase } = testWorker();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${scratchDatabase} WITH (FORCE)`); // nome é constante
    await admin.query(`CREATE DATABASE ${scratchDatabase}`);
  } finally {
    await admin.end();
  }
  return urlForDatabase(adminUrl, scratchDatabase);
}

export function urlForDatabase(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function databaseName(url: string): string {
  return new URL(url).pathname.slice(1);
}
