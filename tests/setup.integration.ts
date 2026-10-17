import {
  closeTestResources,
  closeTestWorker,
  deleteTestWorkerKeys,
  initTestWorker,
  resetTestWorker,
  urlForDatabase,
} from "@agora/domain/testing";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import { vitestWorkerId } from "./config.ts";
import { redisPrefix, scratchDb, workerDb } from "./constants.ts";

// Runs in each Vitest worker.
const workerId = vitestWorkerId();
const scope = inject("scope");
const run = inject("run");
const adminUrl = inject("adminUrl");

initTestWorker({
  databaseUrl: urlForDatabase(adminUrl, workerDb(scope, run, workerId)),
  adminUrl,
  scratchDatabase: scratchDb(scope, run, workerId),
  redisUrl: inject("redisUrl"),
  redisPrefix: redisPrefix(scope, run, workerId),
  redisIsCloudFallback: inject("redisIsCloudFallback"),
});

beforeEach(resetTestWorker);
afterEach(closeTestResources);
afterAll(async () => {
  // Each run has prefixes of its own, so no later run would ever delete what the last test left.
  await deleteTestWorkerKeys();
  await closeTestWorker();
});
