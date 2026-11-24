import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canMaintainCollection } from "../policy/index.ts";
import { type ChangeRefusal, findVisibleCollection, holdCollectionForChange } from "./collection-access.ts";
import { ensureFilesConnection } from "./files-connection.ts";
import { insertItems } from "./library.repo.ts";
import { logCollectionChange } from "./library-log.ts";
import type { LibraryFileView } from "./list-library-files.ts";
import { acceptedKind, type StorageRefusal } from "./upload-library-file.ts";

type UploadError = ChangeRefusal | { code: "file_too_large" } | { code: "file_type_not_supported" } | StorageRefusal;

/**
 * #911 (ADR-0101, amended): whoever maintains a Collection, or an Owner, sends a file straight to it. The file goes to
 * the Collection's own folder, a data source no other Collection can choose nor browse, not to the workspace's Files,
 * and becomes an item of this Collection only: the maintainer never browses a source nor the Library's list of files.
 * Access is checked before the file is looked at and before the Connectors are called; again under the workspace's
 * and the Collection's locks when the folder is ensured; and once more when the item is added, after the Connectors
 * stored the file.
 */
export async function uploadCollectionFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "libraryIndex" | "librarySources" | "libraryUpload">,
  auth: AuthContext,
  collectionId: string,
  input: {
    name: string;
    content: Uint8Array<ArrayBuffer>;
    /**
     * ADR-0159 (#1350): whether the workspace's plan keeps `bytes` more of files; handed in by the billing module, which
     * imports this module's tables and is not imported back.
     */
    allowsStorage?: (bytes: number) => Promise<boolean>;
  },
): Promise<Result<LibraryFileView, UploadError>> {
  // A person who cannot send learns it before the file is looked at; read without a lock, checked again under it.
  const seen = await findVisibleCollection(deps.db, auth, collectionId);
  if (!seen) return err({ code: "collection_not_found" });
  if (!canMaintainCollection({ role: seen.role }, { isMaintainer: seen.isMaintainer }))
    return err({ code: "forbidden" });
  const kind = acceptedKind(deps, input);
  if (!kind.ok) return kind;
  if (input.allowsStorage !== undefined && !(await input.allowsStorage(input.content.byteLength))) {
    return err({ code: "storage_limit_reached" });
  }

  // ADR-0101 (#911): the file goes to the Collection's own folder, which no other Collection can choose.
  const connection = await ensureFilesConnection(
    deps,
    auth,
    (tx) => holdCollectionForChange(tx, auth, collectionId),
    collectionId,
  );
  if (!connection.ok) return connection;
  const file = await deps.librarySources.storeFile({
    workspaceId: auth.workspaceId,
    connectionId: connection.value.id,
    dataSourceId: connection.value.dataSourceId,
    name: input.name,
    kind: kind.value,
    content: input.content,
    uploadedBy: auth.userId,
  });

  const now = deps.clock.now();
  const added = await deps.db.transaction(async (tx) => {
    const held = await holdCollectionForChange(tx, auth, collectionId);
    if (!held.ok) return held;
    // The node of a file in the Core carries its public id (ADR-0046); its upsert may still be on the queue.
    const item = { dataSourceId: connection.value.dataSourceId, nodeId: toPublicId("file", file.id), nodeKind: "file" };
    await insertItems(tx, auth, collectionId, [{ ...item, id: uuidv7(now), title: file.name }], now);
    return ok(undefined);
  });
  if (!added.ok) {
    // The role ended while the file travelled: it must not stay in the Library as a choice no one made.
    const removed = await deps.librarySources.removeFile(auth.workspaceId, file.id);
    deps.logger.info("collection file refused", {
      workspaceId: toPublicId("workspace", auth.workspaceId),
      collectionId: toPublicId("collection", collectionId),
      fileId: toPublicId("file", file.id),
      actorId: toPublicId("user", auth.userId),
      outcome: added.error.code,
      removed: removed.ok,
    });
    return added;
  }
  logCollectionChange(deps, auth, "items", { collectionId });
  // ADR-0014: ids, size and type; the name and the text of the file stay out.
  deps.logger.info("collection file sent", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    collectionId: toPublicId("collection", collectionId),
    fileId: toPublicId("file", file.id),
    actorId: toPublicId("user", auth.userId),
    sizeBytes: file.sizeBytes,
    kind: kind.value,
  });
  // The person sending is who the Connectors recorded as its sender (#298).
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, [auth.userId]);
  return ok({ ...file, uploadedBy: { id: auth.userId, name: names.get(auth.userId) ?? null } });
}
