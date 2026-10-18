// The Connectors' task queues (#244) and the ids of their workflows. Only this service starts and runs them, so the
// names live here and not in @agora/contracts.

/** The upsert queue: one workflow per document on its way to the Core. */
export const UPSERT_TASK_QUEUE = "upsert-queue";

/**
 * ADR-0013: the upsert's id with its readable prefix, as the workflow's id and in the logs. It enters the prefixes of
 * @agora/contracts when an upsert's id first crosses to another service.
 */
export const upsertWorkflowId = (upsertId: string): string => `upsert_${upsertId}`;
