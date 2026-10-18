import type { Logger } from "@agora/domain/logger";
import type { UpsertRetry } from "./config.ts";
import type { Db } from "./db/db.ts";
import type { BlobStore } from "./ports/blob-store.ts";
import type { CoreClient } from "./ports/core-client.ts";
import type { UpsertLauncher } from "./ports/upsert-launcher.ts";
import type { FinishedUpsert } from "./upserts/upserts.ts";

export type Clock = { now(): Date };

export const systemClock: Clock = { now: () => new Date() };

/** What the Connectors' use cases receive, explicitly (skill `arquitetura`). */
export type Deps = {
  db: Db;
  blobs: BlobStore;
  core: CoreClient;
  launcher: UpsertLauncher;
  clock: Clock;
  logger: Logger;
  /** How the queue retries a document, handed to each workflow it starts. */
  upsertRetry: UpsertRetry;
  /** Counts an upsert at its end in the metrics (`recordUpsertEnd` of `@agora/telemetry`). */
  recordUpsertEnd: (upsert: FinishedUpsert) => void;
};
