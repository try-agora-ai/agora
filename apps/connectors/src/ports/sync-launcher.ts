import type { SyncRetry } from "../config.ts";

/**
 * What a sync's workflow receives (#251): ids only. What it reads from Notion stays out of Temporal's history (DEC-053),
 * and so does the Connection's token, which each activity reads from the vault.
 */
export type SyncWorkflowInput = { workspaceId: string; connectorId: string; syncId: string };

/**
 * #317: what a sync's workflow starts with: its ids and how its batches are retried, which the launcher adds from the
 * configuration. A sync started before #317 has no retry, and its workflow keeps the policy it had.
 */
export type SyncWorkflowStart = SyncWorkflowInput & { retry?: SyncRetry };

/** The source a connector reads, which says which workflow syncs it (#253). */
export type SyncProvider = "notion" | "google_drive";

/** Starts the workflow of one sync of a connector, by its provider. Temporal's client lives in the adapter. */
export interface SyncLauncher {
  launch(input: SyncWorkflowInput & { provider: SyncProvider }): Promise<void>;
  close(): Promise<void>;
}

/** #318: what a read of a Notion connector's roots receives: ids only, as a sync's (DEC-053). */
export type RootsReadInput = { workspaceId: string; connectorId: string; readId: string };

/**
 * #318: starts the workflow that reads a Notion connector's roots in the background. A read launched again with the
 * same id while it runs is the same read; one that failed or was stopped runs again.
 */
export interface RootsReader {
  read(input: RootsReadInput): Promise<void>;
}

/**
 * Tells the workflow of a sync that its Connection was reconnected (#255) or removed (#316), so a wait for a
 * reconnection or of a delay (#317) ends and its step looks at the connector now instead of at its next look: it goes
 * on, or, removed, ends. A sync whose workflow already ended has nothing to resume.
 */
export interface SyncResumer {
  resume(input: { syncId: string }): Promise<void>;
}
