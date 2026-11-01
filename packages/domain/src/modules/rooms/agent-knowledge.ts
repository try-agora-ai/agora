import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { CollectionAccessFacts } from "../policy/index.ts";
import type { NamedCollection } from "./entry-access.ts";

/**
 * #754 (ADR-0082): the Collections an agent brings into a Room and takes out of it. The library module keeps them, and
 * imports this one, so this one cannot import it back (ADR-0047): it hands it in with the agents' Tools
 * (`withAgentLibrary`, ADR-0064).
 */
export type AgentKnowledge = {
  /**
   * Under the Room's lock, after the workspace's row (ADR-0026): the active Collections of the agent's current version,
   * by id, their rows held in share mode in that order; those the Room does not have yet; and what each active member
   * reads of those, the grants read held `FOR SHARE` until the transaction ends.
   */
  holdEntering(
    tx: Tx,
    auth: AuthContext,
    input: { roomId: string; agentId: string },
  ): Promise<{
    collections: NamedCollection[];
    newCollectionIds: string[];
    activeMembers: Array<CollectionAccessFacts & { userId: string }>;
  }>;
  /** The agent's rows of `collectionIds` in the Room, written by the caller. */
  bring(
    tx: Tx,
    auth: AuthContext,
    input: { roomId: string; agentId: string; collectionIds: readonly string[]; now: Date },
  ): Promise<void>;
  /**
   * The agent's rows in the Room, marked removed by the caller: the Collections they were, named, and those of them the
   * Room no longer has, which no other agent nor an admin's link keeps.
   */
  takeAway(
    tx: Tx,
    auth: AuthContext,
    input: { roomId: string; agentId: string; now: Date },
  ): Promise<{ collections: NamedCollection[]; leavingCollectionIds: string[] }>;
};

/** What the use cases that put an agent in a Room, or take it out, need of its knowledge. */
export type WithAgentKnowledge = { agentKnowledge: AgentKnowledge };
