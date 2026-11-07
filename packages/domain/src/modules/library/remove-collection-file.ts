import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canMaintainCollection } from "../policy/index.ts";
import { insertRemovalEntry } from "../rooms/index.ts";
import { type ChangeRefusal, findVisibleCollection, holdCollectionForChange } from "./collection-access.ts";
import { findFilesConnection } from "./connections.repo.ts";
import { markItemRemoved } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";

type RemoveError = ChangeRefusal | { code: "file_not_found" } | { code: "source_unavailable" };

/**
 * #955 (ADR-0101): whoever maintains a Collection, or an Owner, removes a file from the Collection's own folder. Only a
 * file the Connectors list in that folder is removed: a file of the workspace's Files or of another Collection's folder
 * is not found, so maintaining one Collection never reaches another's content. The role is checked before the
 * Connectors are asked and again under the workspace's and the Collection's locks, where the item is marked removed;
 * then the Connectors take the file out of the Core. Their failure answers `source_unavailable`, and a new attempt
 * finds the file still listed and removes it.
 */
export async function removeCollectionFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "librarySources">,
  auth: AuthContext,
  collectionId: string,
  fileId: string,
): Promise<Result<void, RemoveError>> {
  const done = (result: Result<void, RemoveError>) => {
    // ADR-0014: ids only; the name of the file stays out.
    deps.logger.info("collection file removal", {
      workspaceId: toPublicId("workspace", auth.workspaceId),
      collectionId: toPublicId("collection", collectionId),
      fileId: toPublicId("file", fileId),
      actorId: toPublicId("user", auth.userId),
      outcome: result.ok ? "removed" : result.error.code,
    });
    return result;
  };
  // Read without a lock, so a person who cannot remove learns nothing from the Connectors; checked again under it.
  const seen = await findVisibleCollection(deps.db, auth, collectionId);
  if (!seen) return done(err({ code: "collection_not_found" }));
  if (!canMaintainCollection({ role: seen.role }, { isMaintainer: seen.isMaintainer }))
    return done(err({ code: "forbidden" }));
  const folder = await findFilesConnection(deps.db, auth, collectionId);
  if (!folder?.dataSourceId) return done(err({ code: "file_not_found" }));
  const listed = await deps.librarySources.isFileListed(auth.workspaceId, folder.id, fileId);
  if (!listed.ok) return done(listed);
  if (!listed.value) return done(err({ code: "file_not_found" }));

  const now = deps.clock.now();
  const dataSourceId = folder.dataSourceId;
  const held = await deps.db.transaction(async (tx) => {
    const collection = await holdCollectionForChange(tx, auth, collectionId);
    if (!collection.ok) return collection;
    // The node of a file in the Core carries its public id (ADR-0046).
    await markItemRemoved(tx, auth, collectionId, { dataSourceId, nodeId: toPublicId("file", fileId) }, now);
    return ok(undefined);
  });
  if (!held.ok) return done(held);
  const removed = await deps.librarySources.removeFile(auth.workspaceId, fileId);
  if (!removed.ok) return done(removed);
  await insertRemovalEntry(deps.db, auth, { id: uuidv7(now), fileId, createdAt: now });
  logCollectionChange(deps, auth, "items", { collectionId });
  return done(ok(undefined));
}
