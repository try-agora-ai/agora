/**
 * ADR-0149: what the workspace's plan allows, from the plan catalog, and what its latest storage snapshot measured
 * (ADR-0147). A limit of `null` is no limit; `allowedModels` of `null` is every model.
 */
export type PlanFacts = {
  allowedModels: readonly string[] | null;
  storedFileBytesLimit: number | null;
  indexedChunksLimit: number | null;
  /** The Library's files and the messages' attachments, in bytes, as the latest snapshot measured them. */
  storedFileBytes: number;
  /** The Core's chunks, as the latest snapshot measured them. */
  indexedChunks: number;
};

/** Whether the workspace's plan lets an agent run on `modelId`: the Trial allows only the cheap models. */
export function canUseModel(facts: PlanFacts, modelId: string): boolean {
  return facts.allowedModels === null || facts.allowedModels.includes(modelId);
}

/** Whether the workspace may keep `incomingBytes` more of files without passing its plan's limit. */
export function canStoreFile(facts: PlanFacts, incomingBytes: number): boolean {
  return withinLimit(facts.storedFileBytesLimit, facts.storedFileBytes, incomingBytes);
}

/** Whether the workspace may index `incomingChunks` more without passing its plan's limit. */
export function canIndexKnowledge(facts: PlanFacts, incomingChunks: number): boolean {
  return withinLimit(facts.indexedChunksLimit, facts.indexedChunks, incomingChunks);
}

/**
 * Reaching the limit is allowed, passing it is not. A workspace the snapshot already measured past it (it is up to a
 * day late, ADR-0147) is refused anything more.
 */
const withinLimit = (limit: number | null, kept: number, incoming: number) =>
  limit === null || kept + incoming <= limit;
