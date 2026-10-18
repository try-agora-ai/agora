import { randomBytes } from "node:crypto";
import { createJsonLogger } from "@agora/domain/logger";
import { testWorkerConnections } from "@agora/domain/testing";
import { inject } from "vitest";
import { createHttpCoreClient } from "../adapters/http-core-client.ts";
import {
  createS3BlobStore,
  createS3Bucket,
  removeS3Bucket,
  type S3BlobStoreOptions,
} from "../adapters/s3-blob-store.ts";
import type { UpsertRetry } from "../config.ts";
import { createDb, type Db } from "../db/db.ts";
import { type Deps, systemClock } from "../deps.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import type { FinishedUpsert } from "../upserts/upserts.ts";

/** The token the fake Core expects, as the Connectors' in its `CORE_CALLER_TOKENS`. */
export const CORE_TOKEN = "token-of-the-connectors-at-the-core-0000";

/** Retries short enough for a test: three attempts, 100 ms apart. */
const FAST_RETRY: UpsertRetry = { maxAttempts: 3, initialMs: 100, maxMs: 100 };

/**
 * A bucket of its own on the test S3 server (compose.yaml, `s3`), for one test file: its name carries a random id, so
 * two runs never share one. The file removes it at its end with `removeTestBucket`.
 */
export async function testBucket(): Promise<S3BlobStoreOptions> {
  const s3Url = inject("s3Url");
  if (s3Url === undefined)
    throw new Error("TEST_S3_URL is missing. Copy .env.example to .env and run: bun run infra:up");
  const url = new URL(s3Url);
  const options = {
    endpoint: url.origin,
    region: "us-east-1",
    bucket: `agora-test-${randomBytes(4).toString("hex")}`,
    accessKeyId: decodeURIComponent(url.username),
    secretAccessKey: decodeURIComponent(url.password),
    forcePathStyle: true,
  };
  await createS3Bucket(options);
  return options;
}

export const removeTestBucket = (bucket: S3BlobStoreOptions | undefined): Promise<void> =>
  bucket === undefined ? Promise.resolve() : removeS3Bucket(bucket);

/** This Vitest worker's database, made from the Connectors' migrations; the caller closes it with `closeDb`. */
export function testDb(): Db {
  return createDb({ url: testWorkerConnections().databaseUrl, max: 4 });
}

/**
 * The Connectors' deps over the worker's database, the test bucket and the fake Core at `coreUrl`. The upserts that
 * reached their end go to `ended` instead of the metrics.
 */
export function testDeps(options: {
  db: Db;
  bucket: S3BlobStoreOptions;
  coreUrl: string;
  launcher: UpsertLauncher;
  retry?: UpsertRetry;
  ended?: FinishedUpsert[];
}): Deps {
  return {
    db: options.db,
    blobs: createS3BlobStore(options.bucket),
    core: createHttpCoreClient({ url: options.coreUrl, token: CORE_TOKEN, timeoutMs: 10_000 }),
    launcher: options.launcher,
    clock: systemClock,
    logger: createJsonLogger({ level: "error" }),
    upsertRetry: options.retry ?? FAST_RETRY,
    recordUpsertEnd: (upsert) => options.ended?.push(upsert),
  };
}
