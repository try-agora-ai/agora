import { randomBytes } from "node:crypto";
import { applyMigrations } from "@agora/domain";
import { urlForDatabase } from "@agora/domain/testing";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { loadTestEnv } from "./config.ts";
import { runDbPrefix, runOfDatabase, templateDb, testDbPrefix, workerDb, workerIds } from "./constants.ts";

declare module "vitest" {
  export interface ProvidedContext {
    scope: string;
    run: string;
    adminUrl: string;
    redisUrl: string;
    redisIsCloudFallback: boolean;
  }
}

const HOW_TO = "Copy .env.example to .env and run: docker compose up -d --wait postgres redis";

/**
 * Runs once per execution, in the Vitest main process: creates a template database with the
 * real migrations and copies one database per worker. The names carry an id of this run, so another run of the same
 * package on the same Postgres (another worktree) keeps its own; the returned teardown drops this run's databases.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const { adminUrl, redisUrl, redisIsCloudFallback, inCloudSession, s3Url } = loadTestEnv();
  if (!adminUrl) throw new Error(`TEST_DATABASE_ADMIN_URL is missing. ${HOW_TO}`);
  if (!redisUrl) throw new Error(`TEST_REDIS_URL is missing. ${HOW_TO}`);
  // ADR-0017: the stand-in exists only for a cloud session without Valkey. Anywhere else (CI, a local machine)
  // the variable would let the tests run against Redis unnoticed, so it is refused.
  if (redisIsCloudFallback && !inCloudSession) {
    throw new Error(
      "AGORA_CLOUD_REDIS_FALLBACK is set outside a Claude Code cloud session. The tests always run against Valkey: " +
        "remove the variable from .env (or from the workflow) and start the server with: bun run infra:up",
    );
  }
  if (redisIsCloudFallback) {
    process.stderr.write(
      "[agora] WARNING: these tests run against the cloud image's Redis, not Valkey (AGORA_CLOUD_REDIS_FALLBACK=true). " +
        "CI is what proves the code against Valkey.\n",
    );
  }

  const scope = project.name;
  if (!/^[a-z]+$/.test(scope)) throw new Error(`Invalid Vitest project name "${scope}": use lowercase letters only.`);

  const { migrationsDir } = project.getProvidedContext();
  const run = randomBytes(4).toString("hex");
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(`Test Postgres is unreachable. ${HOW_TO}`, { cause: error });
  }
  // Held by this connection until the teardown, and lost with it if the run dies: it tells the next run whether
  // these databases still belong to someone. Taken before the first CREATE DATABASE, so no run ever sees a database
  // of this run without the lock.
  const taken = await admin
    .query<{ taken: boolean }>("select pg_try_advisory_lock(hashtext($1)) as taken", [runDbPrefix(scope, run)])
    .then(({ rows }) => rows[0]?.taken === true)
    .catch(async (error: unknown) => {
      await admin.end();
      throw error;
    });
  if (!taken) {
    // The same id drawn by a run still going: its databases are not this run's to drop.
    await admin.end();
    throw new Error(`Test run id ${run} of ${scope} is already in use: run the tests again.`);
  }
  try {
    await dropOverRuns(admin, scope);
    await admin.query(`CREATE DATABASE ${templateDb(scope, run)}`);
    // Opens and closes its own connection: with a connection open on the template, the copy fails.
    await applyMigrations({
      databaseUrl: urlForDatabase(adminUrl, templateDb(scope, run)),
      ...(migrationsDir === undefined ? {} : { migrationsDir }),
    });
    for (const id of workerIds()) {
      await admin.query(`CREATE DATABASE ${workerDb(scope, run, id)} TEMPLATE ${templateDb(scope, run)}`);
    }
  } catch (error) {
    try {
      await dropDatabases(admin, runDbPrefix(scope, run));
    } finally {
      await admin.end();
    }
    throw error;
  }

  project.provide("scope", scope);
  project.provide("run", run);
  project.provide("adminUrl", adminUrl);
  project.provide("redisUrl", redisUrl);
  project.provide("redisIsCloudFallback", redisIsCloudFallback);
  if (s3Url !== undefined) project.provide("s3Url", s3Url);

  return async () => {
    try {
      await dropDatabases(admin, runDbPrefix(scope, run));
    } finally {
      await admin.end(); // releases the lock
    }
  };
}

/**
 * Drops the databases of this package left by runs that are over: those whose lock nobody holds (killed before the
 * teardown) and those named before runs had an id. A run still going in another worktree keeps its lock, and its
 * databases.
 */
async function dropOverRuns(admin: pg.Client, scope: string): Promise<void> {
  const { rows } = await admin.query<{ datname: string }>("select datname from pg_database where datname like $1", [
    `${likePrefix(testDbPrefix(scope))}%`,
  ]);
  const over = new Map<string, boolean>();
  for (const { datname } of rows) {
    const run = runOfDatabase(scope, datname);
    if (run !== undefined && !over.has(run)) {
      const { rows: lock } = await admin.query<{ free: boolean }>("select pg_try_advisory_lock(hashtext($1)) as free", [
        runDbPrefix(scope, run),
      ]);
      over.set(run, lock[0]?.free === true);
    }
    if (run === undefined || over.get(run)) await dropDatabase(admin, datname);
  }
  for (const [run, free] of over) {
    if (free) await admin.query("select pg_advisory_unlock(hashtext($1))", [runDbPrefix(scope, run)]);
  }
}

/** The template, the workers', the scratch ones and those the tests created under the scratch name (missingDatabase). */
async function dropDatabases(admin: pg.Client, prefix: string): Promise<void> {
  const { rows } = await admin.query<{ datname: string }>("select datname from pg_database where datname like $1", [
    `${likePrefix(prefix)}%`,
  ]);
  for (const { datname } of rows) await dropDatabase(admin, datname);
}

async function dropDatabase(admin: pg.Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
}

const likePrefix = (prefix: string): string => prefix.replaceAll("_", "\\_");
