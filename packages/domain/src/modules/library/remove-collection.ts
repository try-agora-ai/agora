import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { markCollectionRemoved } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";
import { countRoomsUsing } from "./room-collections.repo.ts";

/**
 * An Owner removes a Collection (#245): the row is marked removed and stays (ADR-0024); it leaves every list, and its
 * name is free for a new one. Its items and grants stay as they were, unread. A Collection linked to a Room is not
 * removed (#248): the refusal says how many Rooms use it, to be unlinked first. A link waits for the Collection's row,
 * which this holds, so none is written between the count and the removal.
 */
export async function removeCollection(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<void, ChangeRefusal | { code: "collection_in_use"; roomCount: number }>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    const held = await holdCollectionForChange(tx, auth, collectionId);
    if (!held.ok) return held;
    const roomCount = await countRoomsUsing(tx, auth, collectionId);
    if (roomCount > 0) return err({ code: "collection_in_use" as const, roomCount });
    await markCollectionRemoved(tx, auth, collectionId, now);
    return ok(undefined);
  });
  if (outcome.ok) logCollectionChange(deps, auth, "remove", { collectionId });
  return outcome;
}
