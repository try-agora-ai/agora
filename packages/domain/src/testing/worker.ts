import { createClient } from "@redis/client";
import pg from "pg";
import { closeDb, createDb, type Db } from "../platform/db/create-db.ts";

/** What the integration setup (`tests/setup.integration.ts`) hands to each Vitest worker. */
export type TestWorkerContext = {
  /** Database exclusive to this worker, created from the real migrations. */
  databaseUrl: string;
  /** Admin connection, used to create scratch databases. */
  adminUrl: string;
  /** Name of this worker's scratch database. */
  scratchDatabase: string;
  redisUrl: string;
  /** This worker's prefix for Redis keys and Pub/Sub channels. */
  redisPrefix: string;
  /** True only in a cloud session that could not start Valkey and declared the image's Redis as its stand-in (docs/cloud.md). */
  redisIsCloudFallback: boolean;
};

type TestWorker = TestWorkerContext & { db: Db };

let worker: TestWorker | undefined;

export function testWorker(): TestWorker {
  if (!worker) {
    throw new Error(
      "No integration setup: make the package's vitest.config use integrationTest() from tests/vitest.integration.ts",
    );
  }
  return worker;
}

export function initTestWorker(context: TestWorkerContext): void {
  for (const url of [context.databaseUrl, urlForDatabase(context.adminUrl, context.scratchDatabase)]) {
    const name = databaseName(url);
    if (!name.includes("_test_")) throw new Error(`Not a test database: ${name}. Use one with "_test_" in its name.`);
  }
  worker = { ...context, db: createDb({ url: context.databaseUrl, max: 10 }) };
}

export async function closeTestWorker(): Promise<void> {
  if (!worker) return;
  await closeDb(worker.db);
  worker = undefined;
}

/** Runs before each test: empties the application tables and this worker's Redis keys. */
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
        // A transaction left open by a test becomes an error here, not a hang.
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
  // maintNotifications: the same reason as in platform/redis.ts (ADR-0017).
  const client = createClient({ url, maintNotifications: "disabled", socket: { reconnectStrategy: false } });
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

/** Creates (or recreates) this worker's scratch database, empty, and returns its URL. */
export async function createScratchDatabase(): Promise<string> {
  const { adminUrl, scratchDatabase } = testWorker();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${scratchDatabase} WITH (FORCE)`); // the name is a constant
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
