/**
 * What a sync's workflow receives (#251): ids only. What it reads from Notion stays out of Temporal's history (DEC-053),
 * and so does the Connection's token, which each activity reads from the vault.
 */
export type SyncWorkflowInput = { workspaceId: string; connectorId: string; syncId: string };

/** The source a connector reads, which says which workflow syncs it (#253). */
export type SyncProvider = "notion" | "google_drive";

/** Starts the workflow of one sync of a connector, by its provider. Temporal's client lives in the adapter. */
export interface SyncLauncher {
  launch(input: SyncWorkflowInput & { provider: SyncProvider }): Promise<void>;
  close(): Promise<void>;
}
