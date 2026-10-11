import {
  closeTestResources,
  closeTestWorker,
  initTestWorker,
  resetTestWorker,
  urlForDatabase,
} from "@agora/domain/testing";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import { redisPrefix, scratchDb, workerDb } from "./constants.ts";

// Roda em cada worker do Vitest. VITEST_POOL_ID vai de 1 a `maxWorkers`.
const workerId = Number(process.env.VITEST_POOL_ID);
const scope = inject("scope");
const adminUrl = inject("adminUrl");

initTestWorker({
  databaseUrl: urlForDatabase(adminUrl, workerDb(scope, workerId)),
  adminUrl,
  scratchDatabase: scratchDb(scope, workerId),
  redisUrl: inject("redisUrl"),
  redisPrefix: redisPrefix(scope, workerId),
});

beforeEach(resetTestWorker);
afterEach(closeTestResources);
afterAll(closeTestWorker);
