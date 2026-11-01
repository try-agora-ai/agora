import { toPublicId } from "@agora/contracts";

// The Connectors' task queues (#244, #251) and the ids of their workflows. Only this service starts and runs them, so the
// names live here and not in @agora/contracts.

/** The upsert queue: one workflow per document on its way to the Core. */
export const UPSERT_TASK_QUEUE = "upsert-queue";

/** ADR-0013: the upsert's id with its readable prefix, as the workflow's id and in the logs. */
export const upsertWorkflowId = (upsertId: string): string => toPublicId("upsert", upsertId);

/** The Connectors' own queue (#251): the syncs of the connectors, one workflow per sync. */
export const CONNECTORS_TASK_QUEUE = "connectors";

/** ADR-0013: the sync's id with its readable prefix, as the workflow's id and in the logs. */
export const syncWorkflowId = (syncId: string): string => toPublicId("sync", syncId);

/**
 * #571 (ADR-0085): the reads of Notion's roots, on a queue of their own: a read is what an Owner waits for in "Choose
 * what to sync", and on the syncs' queue it waited for a free slot behind every sync of every workspace.
 */
export const ROOTS_TASK_QUEUE = "connectors-roots";

/** #318: a read of a Notion connector's roots with its readable prefix, as the workflow's id and in the logs. */
export const rootsReadWorkflowId = (readId: string): string => toPublicId("rootsRead", readId);
