import type { AgentCollections } from "../agents/index.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { findCollectionStates, insertVersionCollections, listVersionCollectionIds } from "./library.repo.ts";

/** #753 (ADR-0082): the Collections of the agent versions, as the agents' use cases take them (`AgentCollections`). */
export const agentCollections: AgentCollections = {
  async collectionFacts(db, auth, collectionIds) {
    const states = await findCollectionStates(db, auth, collectionIds);
    const granted = new Set(await findGrantedCollectionIds(db, auth, auth.userId));
    return new Map(
      states.map((state) => [
        state.id,
        { name: state.name, active: state.status === "active", hasActiveGrant: granted.has(state.id) },
      ]),
    );
  },
  versionCollectionIds: listVersionCollectionIds,
  giveVersionCollections: insertVersionCollections,
};
