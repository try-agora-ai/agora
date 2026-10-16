import { randomBytes } from "node:crypto";
import pg from "pg";
import { closeDb, createDb, type Db } from "../platform/db/create-db.ts";
import { createRedisClient } from "../platform/redis.ts";

/** What the integration setup (`tests/setup.integration.ts`) hands to each Vitest worker. */
export type TestWorkerContext = {
  /** Database exclusive to this worker, created from the real migrations. */
  databaseUrl: string;
  /** Admin connection, used to create scratch databases. */
  adminUrl: string;
  /** Prefix of the names of the databases this worker creates in tests (createScratchDatabase, missingDatabase). */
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

/** Where this worker's database and Redis are, for a process a test starts on its own (a worker it kills). */
export function testWorkerConnections(): { databaseUrl: string; redisUrl: string; redisPrefix: string } {
  const { databaseUrl, redisUrl, redisPrefix } = testWorker();
  return { databaseUrl, redisUrl, redisPrefix };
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

const LEFTOVER_WAIT_MS = 2_000;

/**
 * Waits until no other connection runs a query or holds a transaction open in this worker's database, for at most
 * `LEFTOVER_WAIT_MS`. A test
 * can end with work of the server still running: a realtime follow reads one more page of the log after delivering
 * the last event the test waited for. TRUNCATE locks the tables one by one, in the catalog's order, and that read
 * holds some of them while asking for the others: the two would deadlock. A connection still busy after the wait
 * is a transaction left open, which the lock timeout below turns into an error.
 */
async function waitForLeftoverQueries(client: pg.PoolClient): Promise<void> {
  const deadline = Date.now() + LEFTOVER_WAIT_MS;
  for (;;) {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
       where datname = current_database() and pid <> pg_backend_pid()
         and state in ('active', 'idle in transaction')`,
    );
    if ((rows[0]?.n ?? 0) === 0 || Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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
      await waitForLeftoverQueries(client);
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
  // Cleanup must fail if the server is down, rather than retrying after the test hook has ended.
  const client = createRedisClient(url, { reconnect: false });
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

/** Creates an empty database for this worker, under a new name (see missingDatabase), and returns its URL. */
export async function createScratchDatabase(): Promise<string> {
  const { url, name } = missingDatabase();
  const admin = new pg.Client({ connectionString: testWorker().adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`); // the name is built by missingDatabase
  } finally {
    await admin.end();
  }
  return url;
}

/**
 * A database of this worker that does not exist: a new name on each call. Making a name missing by dropping it would
 * cost a DROP DATABASE, which waits for a checkpoint and takes seconds under load. The global setup drops what the
 * tests created, at the next run.
 */
export function missingDatabase(): { url: string; name: string } {
  const { adminUrl, scratchDatabase } = testWorker();
  const name = `${scratchDatabase}_${randomBytes(4).toString("hex")}`;
  return { url: urlForDatabase(adminUrl, name), name };
}

export function urlForDatabase(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function databaseName(url: string): string {
  return new URL(url).pathname.slice(1);
}
