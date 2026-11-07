import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canMaintainCollection, canManageLibrary, canSeeCollection } from "../policy/index.ts";
import { hasActiveGrant, isMaintainerOf } from "./grants.repo.ts";
import {
  type CollectionRecord,
  findCollectionRecord,
  holdCollectionStates,
  lockCollectionRecord,
} from "./library.repo.ts";

type NotFound = { code: "collection_not_found" };
export type ChangeRefusal = NotFound | { code: "forbidden" };

async function canSee(
  db: Db | Tx,
  auth: AuthContext,
  role: WorkspaceRole,
  collectionId: string,
  audience: string,
): Promise<boolean> {
  // An Owner sees every Collection: the grant is read only for a member.
  const granted = role === "owner" ? false : await hasActiveGrant(db, auth, collectionId, auth.userId);
  return canSeeCollection({ role }, { hasActiveGrant: granted, audience });
}

/**
 * The Collection, when the caller sees it, with the role they have now (read from the database, not the session).
 * Whoever does not see it, a person who left the workspace included, gets `undefined`, as for one that does not exist.
 */
export async function findVisibleCollection(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<{ record: CollectionRecord; role: WorkspaceRole; isMaintainer: boolean } | undefined> {
  const role = await findActiveRole(db, auth, auth.userId);
  if (!role) return undefined;
  const record = await findCollectionRecord(db, auth, collectionId);
  if (!record || !(await canSee(db, auth, role, collectionId, record.audience))) return undefined;
  return { record, role, isMaintainer: await isMaintainerOf(db, auth, collectionId, auth.userId) };
}

/**
 * The refusal a caller would get changing the Collection, read without a lock: for a check before asking the Core,
 * so a person who cannot change it learns nothing about the items they sent (#245). The change itself checks again,
 * under the locks, with `holdCollectionForChange`.
 */
export async function checkCollectionChange(
  db: Db,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<void, ChangeRefusal>> {
  const role = await findActiveRole(db, auth, auth.userId);
  const record = role && (await findCollectionRecord(db, auth, collectionId));
  if (!role || !record || !(await canSee(db, auth, role, collectionId, record.audience)))
    return err({ code: "collection_not_found" });
  if (!canManageLibrary({ role })) return err({ code: "forbidden" });
  return ok(undefined);
}

/**
 * The Collection locked for a change by its Owner or maintainer (ADR-0101); global content/removal require Library management. The workspace row is held first, so
 * a change of role in progress finishes before (ADR-0026, order of locks). A member who does not see the Collection
 * gets `collection_not_found`; a reader who sees it gets `forbidden`. `lockRooms`, when given, runs between
 * the two, where the Rooms' locks go (#304). #757: it answers with the other Collections the change needs to read,
 * held `FOR SHARE`; every row goes by id, this Collection's among them, so two changes meet at the first they share.
 */
export async function holdCollectionForChange(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  lockRooms?: () => Promise<readonly string[]>,
  requiresLibraryManagement = false,
): Promise<Result<CollectionRecord, ChangeRefusal>> {
  const role = await holdActiveRole(tx, auth, auth.userId);
  const others = (await lockRooms?.()) ?? [];
  let record: CollectionRecord | undefined;
  // ADR-0054: one ordered pass, with the changed Collection taken for update and the others for share.
  for (const id of [...new Set([collectionId, ...others])].sort()) {
    if (id === collectionId) record = await lockCollectionRecord(tx, auth, id);
    else await holdCollectionStates(tx, auth, [id]);
  }
  if (!role || !record || !(await canSee(tx, auth, role, collectionId, record.audience)))
    return err({ code: "collection_not_found" });
  const isMaintainer = await isMaintainerOf(tx, auth, collectionId, auth.userId);
  if (!(requiresLibraryManagement ? canManageLibrary({ role }) : canMaintainCollection({ role }, { isMaintainer })))
    return err({ code: "forbidden" });
  return ok(record);
}

/**
 * ADR-0105: the refusal of a change to the Collection's access by a group, read under the Collection's lock the caller
 * already holds; the same rule as `holdCollectionForChange`: 404 for whoever does not see it, 403 for a reader.
 */
export async function checkCollectionMaintainer(
  tx: Tx,
  auth: AuthContext,
  role: WorkspaceRole,
  collectionId: string,
): Promise<Result<CollectionRecord, ChangeRefusal>> {
  const record = await findCollectionRecord(tx, auth, collectionId);
  if (!record || !(await canSee(tx, auth, role, collectionId, record.audience)))
    return err({ code: "collection_not_found" });
  const isMaintainer = await isMaintainerOf(tx, auth, collectionId, auth.userId);
  if (!canMaintainCollection({ role }, { isMaintainer })) return err({ code: "forbidden" });
  return ok(record);
}
