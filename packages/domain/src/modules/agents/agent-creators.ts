import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { AgentManagerFacts } from "../policy/index.ts";

/**
 * #996: the caller as `canManageAgents` sees them, groups included. Handed in by the Library, which keeps the groups,
 * as `AgentCollections` (ADR-0082), because the Library depends on this module through the Rooms.
 */
export type AgentCreators = {
  /** Without a lock: what the catalog shows them; `undefined` when they are no longer in the workspace. */
  find(db: Db | Tx, auth: AuthContext): Promise<AgentManagerFacts | undefined>;
  /** Holding the workspace row `FOR SHARE` until `tx` ends (ADR-0026), for a change of the catalog. */
  hold(tx: Tx, auth: AuthContext): Promise<AgentManagerFacts | undefined>;
};

/** What the use cases that write or show an agent need to decide who manages it. */
export type WithAgentCreators = { agentCreators: AgentCreators };
