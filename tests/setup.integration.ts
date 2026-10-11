import {
  closeTestResources,
  closeTestWorker,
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
const adminUrl = inject("adminUrl");

initTestWorker({
  databaseUrl: urlForDatabase(adminUrl, workerDb(scope, workerId)),
  adminUrl,
  scratchDatabase: scratchDb(scope, workerId),
  redisUrl: inject("redisUrl"),
  redisPrefix: redisPrefix(scope, workerId),
  redisIsCloudFallback: inject("redisIsCloudFallback"),
});

beforeEach(resetTestWorker);
afterEach(closeTestResources);
afterAll(closeTestWorker);
