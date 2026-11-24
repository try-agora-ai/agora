import type { Logger } from "@agora/domain/logger";
import type { UpsertRetry } from "./config.ts";
import type { Db } from "./db/db.ts";
import type { BlobStore } from "./ports/blob-store.ts";
import type { CoreClient } from "./ports/core-client.ts";
import type { CredentialVault } from "./ports/credential-vault.ts";
import type { DriveApi } from "./ports/drive-api.ts";
import type { IndexingAllowance } from "./ports/indexing-allowance.ts";
import type { NotionApi } from "./ports/notion-api.ts";
import type { RootsReader, SyncLauncher, SyncResumer } from "./ports/sync-launcher.ts";
import type { UpsertLauncher } from "./ports/upsert-launcher.ts";
import type { FinishedUpsert, LaunchRecovery } from "./upserts/upserts.ts";

export type Clock = { now(): Date };

export type NotionCadence = { cycleMs: number; sweepMs: number };

export const systemClock: Clock = { now: () => new Date() };

/** What the Connectors' use cases receive, explicitly (skill `arquitetura`). */
export type Deps = {
  db: Db;
  blobs: BlobStore;
  core: CoreClient;
  launcher: UpsertLauncher;
  /** ADR-0159 (#1350): whether the workspace's plan lets one more of its documents go to the Core, asked of the API. */
  indexing: IndexingAllowance;
  /** The vault of the Connections' credentials (#251): the access token of a Connection, already renewed. */
  vault: CredentialVault;
  /** Notion's API with a Connection's access token, at the configured version and within its limit of requests. */
  /** `beforeEachCall` runs before each request the client sends, its repetitions included, and may throw to stop it (#316). */
  notion: (accessToken: string, beforeEachCall: () => Promise<void>) => NotionApi;
  /** Google Drive's and Sheets' APIs with a Connection's access token, within their limits of requests (#253). */
  /** `beforeEachCall` as in `notion` (#316). */
  drive: (accessToken: string, beforeEachCall: () => Promise<void>) => DriveApi;
  /** Starts the sync of a connector (#251). */
  syncLauncher: SyncLauncher;
  /** Wakes up the sync of a connector an Owner reconnected (#255). */
  syncResumer: SyncResumer;
  /** #318: starts the background read of a Notion connector's roots. */
  rootsReader: RootsReader;
  /**
   * #254: how often a synced Google Drive connector asks Drive what changed. Read by the sync's workflow at each wait, so
   * a change of configuration reaches the syncs already running.
   */
  driveCycleMs: number;
  /**
   * #252: how often a synced connector asks Notion what changed, and how often it sweeps out what is gone. Read by the
   * sync's workflow at each wait, so a change of configuration reaches the syncs already running.
   */
  notionCadence: NotionCadence;
  clock: Clock;
  logger: Logger;
  /** How the queue retries a document, handed to each workflow it starts. */
  upsertRetry: UpsertRetry;
  /** Counts an upsert at its end in the metrics (`recordUpsertEnd` of `@agora/telemetry`). */
  recordUpsertEnd: (upsert: FinishedUpsert) => void;
  /** #325: counts a round of the recovery of launches in the metrics (`recordUpsertLaunchRecovery` of `@agora/telemetry`). */
  recordLaunchRecovery: (recovery: LaunchRecovery) => void;
  /**
   * #254: records how far behind Drive a cycle starts, the time since the one before read its changes
   * (`recordDriveCycleLag` of `@agora/telemetry`).
   */
  recordDriveCycleLag: (lagMs: number) => void;
  /**
   * #252: records how far behind Notion a cycle starts, the time since the look of the one before
   * (`recordNotionCycleLag` of `@agora/telemetry`).
   */
  recordNotionCycleLag: (lagMs: number) => void;
  /** #317: counts a sync that became delayed, by provider and reason (`recordSyncDelayed` of `@agora/telemetry`). */
  recordSyncDelayed: (provider: string, reason: string) => void;
};
