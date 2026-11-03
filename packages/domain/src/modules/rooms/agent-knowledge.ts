import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { CollectionAccessFacts } from "../policy/index.ts";
import type { NamedCollection } from "./entry-access.ts";
import type { RoomEventAuthor } from "./room-event.ts";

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

/**
 * #757 (ADR-0082): the agents suspended in a Room come back in the transaction that makes it true that every active
 * member reads all they know. The library module does it, and the departures of a member, here, hand it in.
 */
export type AgentReturns = {
  /**
   * The agents suspended in `roomIds`, their rows held `FOR SHARE`, by id, before the Rooms' locks (ADR-0026: agent, then
   * Room). A return writes rows that point to the agent, so without this an edit holding it and waiting for the Room
   * would close a cycle with a transaction holding the Room.
   */
  holdWaiting(tx: Tx, auth: AuthContext, roomIds: readonly string[]): Promise<string[]>;
  /**
   * Under the locks of `roomIds`, by id, and after the workspace's row (ADR-0026): takes the Collections of what the
   * suspended agents know, then the grants of the Rooms' active members, and brings back those every one of them reads.
   * `agentIds`, when given, are the only ones it may bring back: those `holdWaiting` held. Without it, the caller holds
   * the workspace's row exclusively, so no edit is in progress.
   */
  bringBack(
    tx: Tx,
    deps: Pick<Deps, "clock">,
    auth: AuthContext,
    input: { roomIds: readonly string[]; author: RoomEventAuthor; agentIds?: readonly string[] },
  ): Promise<AgentReturn[]>;
  /** After the commit: the notice of each Room's last event and the log line of each return. */
  announce(deps: Pick<Deps, "redis" | "logger">, auth: AuthContext, returns: readonly AgentReturn[]): Promise<void>;
};

export type AgentReturn = { roomId: string; agentId: string; seq: number };

/** What the use cases that put an agent in a Room, or take it out, need of its knowledge. */
export type WithAgentKnowledge = { agentKnowledge: AgentKnowledge };
