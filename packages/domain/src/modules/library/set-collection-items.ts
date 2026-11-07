import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type ChangeRefusal, checkCollectionChange, holdCollectionForChange } from "./collection-access.ts";
import { type CollectionItemInput, diffItems, type ItemRefusal, resolveItems } from "./collection-items.ts";
import { findFilesConnection } from "./connections.repo.ts";
import { insertItems, listItemRecords, markItemRemoved } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";

/**
 * An Owner replaces the items of a Collection with `items` (#245), each checked against the Core first. An item kept
 * stays as it was, with the title it had; one taken out is marked removed (ADR-0024). The files of the Collection's
 * own folder are not among the choices (#911).
 */
export async function setCollectionItems(
  deps: Pick<Deps, "db" | "clock" | "logger" | "libraryIndex">,
  auth: AuthContext,
  collectionId: string,
  items: CollectionItemInput[],
): Promise<Result<{ items: number }, ChangeRefusal | ItemRefusal>> {
  // Before the Core: a person who cannot change the Collection must not learn from the error whether a node exists.
  const allowed = await checkCollectionChange(deps.db, auth, collectionId);
  if (!allowed.ok) return allowed;
  // #911: the files sent to the Collection's own folder stay as they are: the editor neither chooses nor drops them.
  const folder = (await findFilesConnection(deps.db, auth, collectionId))?.dataSourceId;
  // Outside the transaction: the Core may answer slowly. The transaction checks the access again, under the locks.
  const wanted = await resolveItems(
    deps,
    auth,
    items.filter((item) => item.dataSourceId !== folder),
  );
  if (!wanted.ok) return wanted;
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    const held = await holdCollectionForChange(tx, auth, collectionId, undefined, true);
    if (!held.ok) return held;
    const current = (await listItemRecords(tx, auth, [collectionId])).get(collectionId) ?? [];
    const chosen = current.filter((item) => item.dataSourceId !== folder);
    const { removed, added } = diffItems(chosen, wanted.value);
    for (const item of removed) await markItemRemoved(tx, auth, collectionId, item, now);
    await insertItems(
      tx,
      auth,
      collectionId,
      added.map((item) => ({ ...item, id: uuidv7(now) })),
      now,
    );
    return ok({ items: current.length - removed.length + added.length, changed: removed.length + added.length > 0 });
  });
  if (!outcome.ok) return outcome;
  if (outcome.value.changed) logCollectionChange(deps, auth, "items", { collectionId, items: outcome.value.items });
  return ok({ items: outcome.value.items });
}
