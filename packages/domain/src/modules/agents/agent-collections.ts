import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type AgentManagerFacts, canEditAgentKnowledge } from "../policy/index.ts";

/** What an agent needs to know of one of its Collections, as the person asking stands towards it. */
type CollectionFacts = {
  name: string;
  /** A removed Collection keeps its row and its place in the versions that had it (ADR-0024). */
  active: boolean;
  /** Whether the person asking holds an active grant to it; an Owner reads it either way (`canSeeCollection`). */
  hasActiveGrant: boolean;
  audience?: string;
};

/**
 * #753 (ADR-0082): the Collections of the agent versions, as the Library keeps them. Handed in by the Library, as
 * `AgentTools` (ADR-0064), because the Library depends on this module through the Rooms.
 */
export type AgentCollections = {
  /** The Collections of the caller's workspace among `collectionIds`, removed ones included, by id. */
  collectionFacts(db: Db | Tx, auth: AuthContext, collectionIds: string[]): Promise<Map<string, CollectionFacts>>;
  /**
   * The same in the transaction that saves the agent, the Collections' rows and the caller's grants held in share mode
   * until it ends (#754, N1 of the review of #753): a removal of one of them, or a revoke of the grant, waits for the
   * save or finished before it, so the save never decides on a state that changed under it.
   */
  holdCollectionFacts(tx: Tx, auth: AuthContext, collectionIds: string[]): Promise<Map<string, CollectionFacts>>;
  /** #1409: the workspace's active Company, which a new agent reads unless its creator chose its Collections. */
  companyCollectionId(db: Db | Tx, auth: AuthContext): Promise<string | undefined>;
  /** The Collections each version was given, removed ones included, by version. */
  versionCollectionIds(db: Db | Tx, auth: AuthContext, versionIds: string[]): Promise<Map<string, string[]>>;
  /** Gives the version written in `tx` its Collections; never changed afterwards. */
  giveVersionCollections(
    tx: Tx,
    auth: AuthContext,
    input: { agentId: string; versionId: string; collectionIds: string[]; now: Date },
  ): Promise<void>;
};

/** What the use cases that write or show an agent need of its Collections. */
export type WithAgentCollections = { agentCollections: AgentCollections };

type KnowledgeRefusal = { code: "collection_not_found" } | { code: "knowledge_forbidden" };

/**
 * The Collections a new version of an agent is written with, as its Tools are: `requested` left out keeps the
 * active ones of the version it follows (`current`); given, each one must be an active Collection of the caller's
 * workspace, or the save is refused whole (`collection_not_found`). Then the person must read every Collection of
 * `current` and of the new version (`canEditAgentKnowledge`). `kept` is what an edit without Collections would write:
 * a Collection removed since is not a change of the editor's.
 */
export async function versionCollections(
  tx: Tx,
  agentCollections: AgentCollections,
  auth: AuthContext,
  change: {
    actor: AgentManagerFacts;
    agent: { createdBy: string } | undefined;
    requested: string[] | undefined;
    current: string[];
  },
): Promise<Result<{ collectionIds: string[]; kept: string[] }, KnowledgeRefusal>> {
  const { actor, agent, requested, current } = change;
  const wanted = [...new Set(requested ?? current)];
  // Every Collection of `current` and of the new version: they are the ones asked for here, since `wanted` is `current`
  // when nothing is requested and the new version when something is.
  const facts = await agentCollections.holdCollectionFacts(tx, auth, [...new Set([...wanted, ...current])]);
  const active = (collectionId: string) => facts.get(collectionId)?.active === true;
  const kept = current.filter(active);
  const collectionIds = requested === undefined ? kept : wanted;
  if (!collectionIds.every(active)) return err({ code: "collection_not_found" });
  if (!canEditAgentKnowledge(actor, agent, [...facts.values()])) return err({ code: "knowledge_forbidden" });
  return ok({ collectionIds, kept });
}

/** The Collections the version `versionId` was given, removed ones included. */
export async function collectionsOfVersion(
  db: Db | Tx,
  agentCollections: AgentCollections,
  auth: AuthContext,
  versionId: string,
): Promise<string[]> {
  return (await agentCollections.versionCollectionIds(db, auth, [versionId])).get(versionId) ?? [];
}
