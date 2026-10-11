import { applyMigrations } from "@agora/domain";
import { urlForDatabase } from "@agora/domain/testing";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { loadTestEnv } from "./config.ts";
import { scratchDb, templateDb, workerDb, workerIds } from "./constants.ts";

declare module "vitest" {
  export interface ProvidedContext {
    scope: string;
    adminUrl: string;
    redisUrl: string;
    redisIsCloudFallback: boolean;
  }
}

const HOW_TO = "Copy .env.example to .env and run: docker compose up -d --wait postgres redis";

/**
 * Runs once per execution, in the Vitest main process: creates a template database with the
 * real migrations and copies one database per worker.
 */
export default async function setup(project: TestProject): Promise<void> {
  const { adminUrl, redisUrl, redisIsCloudFallback, onGithubActions } = loadTestEnv();
  if (!adminUrl) throw new Error(`TEST_DATABASE_ADMIN_URL is missing. ${HOW_TO}`);
  if (!redisUrl) throw new Error(`TEST_REDIS_URL is missing. ${HOW_TO}`);
  // ADR-0017: the stand-in exists only for a cloud session without Valkey; CI is what proves the server is Valkey.
  if (redisIsCloudFallback && onGithubActions) {
    throw new Error(
      "AGORA_CLOUD_REDIS_FALLBACK is set in CI. CI always runs the tests against Valkey: remove the variable from the workflow.",
    );
  }

  const scope = project.name;
  if (!/^[a-z]+$/.test(scope)) throw new Error(`Invalid Vitest project name "${scope}": use lowercase letters only.`);

  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(`Test Postgres is unreachable. ${HOW_TO}`, { cause: error });
  }
  try {
    const stale = [templateDb(scope), ...workerIds().flatMap((id) => [workerDb(scope, id), scratchDb(scope, id)])];
    for (const name of stale) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); // the names are constants
    }
    await admin.query(`CREATE DATABASE ${templateDb(scope)}`);
    // Opens and closes its own connection: with a connection open on the template, the copy fails.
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
  project.provide("redisIsCloudFallback", redisIsCloudFallback);
}
