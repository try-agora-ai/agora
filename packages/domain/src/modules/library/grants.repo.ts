import { and, asc, count, eq, inArray } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { collectionGrant } from "./library.schema.ts";

/** An active grant: who has access, who granted it and when. */
export type GrantRecord = { userId: string; grantedBy: string; grantedAt: Date };

const isActive = eq(collectionGrant.status, "active");

/** Whether the person holds an active grant to the Collection of the caller's workspace. */
export async function hasActiveGrant(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: collectionGrant.id })
    .from(collectionGrant)
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        eq(collectionGrant.collectionId, collectionId),
        eq(collectionGrant.userId, userId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * #301: who of `userIds` holds an active grant to the Collection, with those grants held `FOR SHARE` until the
 * transaction ends: a revoke of one of them, which takes the Collection's row first, has either finished or waits.
 */
export async function holdGrantHolders(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await tx
    .select({ userId: collectionGrant.userId })
    .from(collectionGrant)
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        eq(collectionGrant.collectionId, collectionId),
        inArray(collectionGrant.userId, [...userIds]),
      ),
    )
    .for("share");
  return new Set(rows.map((row) => row.userId));
}

/** The Collections of the caller's workspace the person holds an active grant to, removed ones included. */
export async function findGrantedCollectionIds(db: Db | Tx, auth: AuthContext, userId: string): Promise<string[]> {
  const rows = await db
    .select({ collectionId: collectionGrant.collectionId })
    .from(collectionGrant)
    .where(and(inWorkspace(collectionGrant.workspaceId, auth), isActive, eq(collectionGrant.userId, userId)));
  return rows.map((row) => row.collectionId);
}

/** #303: the Collections each of `userIds` holds an active grant to, removed ones included; one without any is left out. */
export async function findGrantedCollectionIdsOfEach(
  db: Db | Tx,
  auth: AuthContext,
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ userId: collectionGrant.userId, collectionId: collectionGrant.collectionId })
    .from(collectionGrant)
    .where(
      and(inWorkspace(collectionGrant.workspaceId, auth), isActive, inArray(collectionGrant.userId, [...userIds])),
    );
  const granted = new Map<string, string[]>();
  for (const row of rows) granted.set(row.userId, [...(granted.get(row.userId) ?? []), row.collectionId]);
  return granted;
}

/**
 * #301: the Collections of the caller's workspace the person holds an active grant to, with those grants held
 * `FOR SHARE` until the transaction ends, so none of them is revoked under a decision made on it.
 */
export async function holdGrantedCollectionIds(tx: Tx, auth: AuthContext, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ collectionId: collectionGrant.collectionId })
    .from(collectionGrant)
    .where(and(inWorkspace(collectionGrant.workspaceId, auth), isActive, eq(collectionGrant.userId, userId)))
    .for("share");
  return rows.map((row) => row.collectionId);
}

/** The active grants of the Collection, the oldest first. */
export async function listGrantRecords(db: Db | Tx, auth: AuthContext, collectionId: string): Promise<GrantRecord[]> {
  return db
    .select({
      userId: collectionGrant.userId,
      grantedBy: collectionGrant.grantedBy,
      grantedAt: collectionGrant.createdAt,
    })
    .from(collectionGrant)
    .where(
      and(inWorkspace(collectionGrant.workspaceId, auth), isActive, eq(collectionGrant.collectionId, collectionId)),
    )
    .orderBy(asc(collectionGrant.createdAt), asc(collectionGrant.id));
}

export async function insertGrant(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; collectionId: string; userId: string; now: Date },
): Promise<void> {
  await tx.insert(collectionGrant).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    collectionId: values.collectionId,
    userId: values.userId,
    grantedBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

/** Marks the person's active grant to the Collection revoked by the caller; `false` when there was none. */
export async function markGrantRevoked(
  tx: Tx,
  auth: AuthContext,
  input: { collectionId: string; userId: string; now: Date },
): Promise<boolean> {
  const rows = await tx
    .update(collectionGrant)
    .set({ status: "revoked", revokedBy: auth.userId, revokedAt: input.now })
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        eq(collectionGrant.collectionId, input.collectionId),
        eq(collectionGrant.userId, input.userId),
      ),
    )
    .returning({ id: collectionGrant.id });
  return rows.length > 0;
}

/** How many grants of the caller's workspace are active: the source of the "active grants" metric. */
export async function countActiveGrants(db: Db | Tx, auth: AuthContext): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(collectionGrant)
    .where(and(inWorkspace(collectionGrant.workspaceId, auth), isActive));
  return row?.n ?? 0;
}
