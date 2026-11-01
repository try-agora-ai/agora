import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";

/** A Room that took new events, to be announced once the transaction commits (ADR-0005). */
export type RoomNotice = { roomId: string; seq: number };

/**
 * #757 (ADR-0082): what a change of an agent's knowledge writes in the Rooms it is in. The rooms and library modules
 * keep them, and import this one, so they hand it in (`withAgentLibrary`), as the agent's Tools (ADR-0064).
 */
export type AgentRooms = {
  /**
   * Under the agent's row, held for update: the Rooms it is in, active or suspended, their rows held for update by id
   * (ADR-0026), before the Collections the edit reads.
   */
  holdRooms(tx: Tx, auth: AuthContext, agentId: string): Promise<string[]>;
  /**
   * In each Room of `roomIds`, the agent's knowledge as `collectionIds` now: the Collections that left it go, the new
   * ones come where every active member reads them, and where one does not, the agent is suspended and takes all of its
   * Collections out; a suspended agent comes back where every member reads them all. The Rooms it wrote in.
   */
  applyKnowledge(
    tx: Tx,
    deps: Pick<Deps, "clock">,
    auth: AuthContext,
    input: { agentId: string; name: string; roomIds: string[]; collectionIds: string[] },
  ): Promise<RoomNotice[]>;
  /** Tells each Room of `notices` its new events, after the commit. */
  announce(deps: Pick<Deps, "redis" | "logger">, notices: RoomNotice[]): Promise<void>;
};

/** What the use cases that change an agent's knowledge need of its Rooms. */
export type WithAgentRooms = { agentRooms: AgentRooms };
