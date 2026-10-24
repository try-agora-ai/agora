import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { CollectionAccessFacts } from "../policy/index.ts";

/** A Collection by id and its name now, for the events and the screens that name what a person lacks. */
export type NamedCollection = { collectionId: string; name: string };

/**
 * What `canJoin` needs to know about the Room's Collections (#303): the entry requirement and what a person reads.
 * The library module keeps both and imports this one, so this one cannot import it back (ADR-0047); the use cases that
 * put a person in a Room receive library's `entryAccess` as a parameter instead, which leaves no entry without it.
 */
export type EntryAccess = {
  /**
   * The Room's entry requirement, by id, and what the person reads now. Called in the transaction that holds the Room's
   * lock, so the links stay as read; the person's grants are held `FOR SHARE` until it ends.
   */
  hold(tx: Tx, auth: AuthContext, input: { roomId: string; userId: string }): Promise<EntryFacts>;
  /** The Collections of the requirement each of `userIds` lacks, named, without a lock: what a list shows. */
  missingForEach(
    db: Db,
    auth: AuthContext,
    roomId: string,
    userIds: readonly string[],
  ): Promise<Map<string, NamedCollection[]>>;
  /** The names now of the Collections of `collectionIds`, removed ones included, in that order. */
  name(db: Db | Tx, auth: AuthContext, collectionIds: readonly string[]): Promise<NamedCollection[]>;
};

export type EntryFacts = { required: string[]; person: CollectionAccessFacts };
