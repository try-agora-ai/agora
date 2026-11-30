import type { AgentCollections } from "../agents/index.ts";
import { findGrantedCollectionIds, holdGrantedCollectionIds } from "./grants.repo.ts";
import {
  findCollectionStates,
  findCompanyCollectionId,
  holdCollectionStates,
  insertVersionCollections,
  listVersionCollectionIds,
} from "./library.repo.ts";

/** The facts `AgentCollections` gives, from the states of the Collections and the Collections the caller is granted. */
const factsOf = (
  states: Array<{ id: string; name: string; status: string; audience: string }>,
  grantedIds: string[],
) => {
  const granted = new Set(grantedIds);
  return new Map(
    states.map((state) => [
      state.id,
      {
        name: state.name,
        active: state.status === "active",
        hasActiveGrant: granted.has(state.id),
        audience: state.audience,
      },
    ]),
  );
};

/** #753 (ADR-0082): the Collections of the agent versions, as the agents' use cases take them (`AgentCollections`). */
export const agentCollections: AgentCollections = {
  async collectionFacts(db, auth, collectionIds) {
    const states = await findCollectionStates(db, auth, collectionIds);
    return factsOf(states, await findGrantedCollectionIds(db, auth, auth.userId));
  },
  // ADR-0026: the Collections' rows, by id, before the grants to them.
  async holdCollectionFacts(tx, auth, collectionIds) {
    const states = await holdCollectionStates(tx, auth, collectionIds);
    return factsOf(states, await holdGrantedCollectionIds(tx, auth, auth.userId));
  },
  companyCollectionId: findCompanyCollectionId,
  versionCollectionIds: listVersionCollectionIds,
  giveVersionCollections: insertVersionCollections,
};
