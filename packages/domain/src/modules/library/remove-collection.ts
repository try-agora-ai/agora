import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { countAgentsKnowing, markCollectionRemoved } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";
import { countRoomsUsing } from "./room-collections.repo.ts";

/**
 * An Owner removes a Collection (#245): the row is marked removed and stays (ADR-0024); it leaves every list, and its
 * name is free for a new one. Its items and grants stay as they were, unread. A Collection linked to a Room is not
 * removed (#248): the refusal says how many Rooms use it, to be unlinked first. A link waits for the Collection's row,
 * which this holds, so none is written between the count and the removal. #754 (ADR-0082): nor one an agent knows now:
 * the refusal says how many agents, whose knowledge is changed first.
 */
export async function removeCollection(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  collectionId: string,
): Promise<
  Result<
    void,
    | ChangeRefusal
    | { code: "collection_in_use"; roomCount: number; agentCount: number }
    | { code: "company_collection_fixed" }
  >
> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    const held = await holdCollectionForChange(tx, auth, collectionId, undefined, true);
    if (!held.ok) return held;
    // #946: the Company stays in every workspace, open to all its people.
    if (held.value.isCompany) return err({ code: "company_collection_fixed" as const });
    const roomCount = await countRoomsUsing(tx, auth, collectionId);
    const agentCount = await countAgentsKnowing(tx, auth, collectionId);
    if (roomCount > 0 || agentCount > 0) return err({ code: "collection_in_use" as const, roomCount, agentCount });
    await markCollectionRemoved(tx, auth, collectionId, now);
    return ok(undefined);
  });
  if (outcome.ok) logCollectionChange(deps, auth, "remove", { collectionId });
  return outcome;
}
