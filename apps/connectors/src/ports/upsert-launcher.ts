import type { UpsertRetry } from "../config.ts";

/**
 * What the upsert's workflow receives (#244): ids and the retry policy, never the document. The text stays in the
 * object storage, out of Temporal's history (DEC-053).
 */
export type UpsertWorkflowInput = { upsertId: string; workspaceId: string; retry: UpsertRetry };

/** Starts the workflow of one upsert on the queue. Temporal's client lives in the adapter. */
export interface UpsertLauncher {
  launch(input: UpsertWorkflowInput): Promise<void>;
  close(): Promise<void>;
}
