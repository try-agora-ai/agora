import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { markCollectionRemoved } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";

/**
 * An Owner removes a Collection (#245): the row is marked removed and stays (ADR-0024); it leaves every list, and its
 * name is free for a new one. Its items and grants stay as they were, unread. Blocking the removal of a Collection a
 * Room uses is #248.
 */
export async function removeCollection(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<void, ChangeRefusal>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    const held = await holdCollectionForChange(tx, auth, collectionId);
    if (!held.ok) return held;
    await markCollectionRemoved(tx, auth, collectionId, now);
    return ok(undefined);
  });
  if (outcome.ok) logCollectionChange(deps, auth, "remove", { collectionId });
  return outcome;
}
