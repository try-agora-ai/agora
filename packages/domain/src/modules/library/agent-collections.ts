import type { AgentCollections } from "../agents/index.ts";
import { findCollectionFacts, insertVersionCollections, listVersionCollectionIds } from "./library.repo.ts";

/** #753 (ADR-0082): the Collections of the agent versions, as the agents' use cases take them (`AgentCollections`). */
export const agentCollections: AgentCollections = {
  collectionFacts: findCollectionFacts,
  versionCollectionIds: listVersionCollectionIds,
  giveVersionCollections: insertVersionCollections,
};
