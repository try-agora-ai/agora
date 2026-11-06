import { and, asc, count, eq, inArray, or, type SQL } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { user, workspaceMember } from "../identity/index.ts";
import { collectionGrant } from "./library.schema.ts";

/** An active grant: who has access, who granted it and when. */
export type GrantRecord = { userId: string; grantedBy: string; grantedAt: Date; role: string };

const isActive = eq(collectionGrant.status, "active");

const ofPerson = (auth: AuthContext, userId: string) =>
  and(inWorkspace(collectionGrant.workspaceId, auth), isActive, eq(collectionGrant.userId, userId));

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
 * #301: who of `userIds` holds an active grant to the Collection, with those grants held `FOR SHARE`, by id, until the
 * transaction ends: a revoke of one of them, which takes the Collection's row first, has either finished or waits.
 */
export async function holdGrantHolders(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await lockGrants(
    tx,
    and(
      inWorkspace(collectionGrant.workspaceId, auth),
      isActive,
      eq(collectionGrant.collectionId, collectionId),
      inArray(collectionGrant.userId, [...userIds]),
    ),
    "share",
  );
  return new Set(rows.map((row) => row.userId));
}

/** The Collections of the caller's workspace the person holds an active grant to, removed ones included. */
export async function findGrantedCollectionIds(db: Db | Tx, auth: AuthContext, userId: string): Promise<string[]> {
  const rows = await db
    .select({ collectionId: collectionGrant.collectionId })
    .from(collectionGrant)
    .where(ofPerson(auth, userId));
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
 * `FOR SHARE`, by id, until the transaction ends, so none of them is revoked under a decision made on it.
 */
export async function holdGrantedCollectionIds(tx: Tx, auth: AuthContext, userId: string): Promise<string[]> {
  const rows = await lockGrants(tx, ofPerson(auth, userId), "share");
  return rows.map((row) => row.collectionId);
}

/**
 * ADR-0091: one pass by id, taking the recipient's active grants for update and the other members' grants for share.
 * Taking a reader's grants for update can deadlock with their edit in a disjoint Room: it already holds those for
 * share before reading the recipient's. The Collection locks protect the set of third-party grants read here.
 */
export async function lockGrantsForChange(
  tx: Tx,
  auth: AuthContext,
  input: { userId: string; collectionIds: readonly string[]; userIds: readonly string[] },
): Promise<void> {
  const grants = await tx
    .select({ id: collectionGrant.id, userId: collectionGrant.userId })
    .from(collectionGrant)
    .where(
      or(
        ofPerson(auth, input.userId),
        and(
          inWorkspace(collectionGrant.workspaceId, auth),
          isActive,
          inArray(collectionGrant.collectionId, [...input.collectionIds]),
          inArray(collectionGrant.userId, [...input.userIds]),
        ),
      ),
    )
    .orderBy(asc(collectionGrant.id));
  for (const grant of grants) {
    await lockGrants(
      tx,
      and(inWorkspace(collectionGrant.workspaceId, auth), isActive, eq(collectionGrant.id, grant.id)),
      grant.userId === input.userId ? "update" : "share",
    );
  }
}

/**
 * #754 (ADR-0054): who of `userIds` holds an active grant to each of `collectionIds`, those grants held `FOR SHARE`
 * until the transaction ends, in one call, by grant id: a grant or a revoke of another grant of the same person waits
 * in the same order, never in the opposite one.
 */
export async function holdGrantsTo(
  tx: Tx,
  auth: AuthContext,
  collectionIds: readonly string[],
  userIds: readonly string[],
): Promise<Array<{ collectionId: string; userId: string }>> {
  return lockGrants(
    tx,
    and(
      inWorkspace(collectionGrant.workspaceId, auth),
      isActive,
      inArray(collectionGrant.collectionId, [...collectionIds]),
      inArray(collectionGrant.userId, [...userIds]),
    ),
    "share",
  );
}

/**
 * The one way to lock grants (ADR-0054): by id, whatever the filter and the mode. A reader holding them `FOR SHARE`
 * and a change taking them `FOR UPDATE` meet at the first grant both want. In the table's order, a read could hold
 * a grant of a larger id while a change held a smaller one, each waiting for the other's (40P01).
 */
async function lockGrants(tx: Tx, where: SQL | undefined, mode: "share" | "update") {
  return tx
    .select({ collectionId: collectionGrant.collectionId, userId: collectionGrant.userId })
    .from(collectionGrant)
    .where(where)
    .orderBy(asc(collectionGrant.id))
    .for(mode);
}

/** The active grants of the Collection, the oldest first. */
export async function listGrantRecords(db: Db | Tx, auth: AuthContext, collectionId: string): Promise<GrantRecord[]> {
  return db
    .select({
      userId: collectionGrant.userId,
      grantedBy: collectionGrant.grantedBy,
      grantedAt: collectionGrant.createdAt,
      role: collectionGrant.role,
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
  values: { id: string; collectionId: string; userId: string; role?: "reader" | "maintainer"; now: Date },
): Promise<void> {
  await tx.insert(collectionGrant).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    collectionId: values.collectionId,
    userId: values.userId,
    grantedBy: auth.userId,
    role: values.role ?? "reader",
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

/** The caller already holds the Collection for changes, which serialize all grant writers. */
export async function findGrantRole(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
  userId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ role: collectionGrant.role })
    .from(collectionGrant)
    .where(and(ofPerson(auth, userId), eq(collectionGrant.collectionId, collectionId)))
    .limit(1);
  return row?.role;
}

export async function setGrantRole(
  tx: Tx,
  auth: AuthContext,
  input: { collectionId: string; userId: string; role: "reader" | "maintainer" },
): Promise<void> {
  await tx
    .update(collectionGrant)
    .set({ role: input.role })
    .where(and(ofPerson(auth, input.userId), eq(collectionGrant.collectionId, input.collectionId)));
}

/** Readers may learn who maintains the Collection they already see; departed people are not listed. */
export async function listMaintainers(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<Array<{ collectionId: string; id: string; name: string }>> {
  if (collectionIds.length === 0) return [];
  return db
    .select({ collectionId: collectionGrant.collectionId, id: user.id, name: user.name })
    .from(collectionGrant)
    .innerJoin(
      workspaceMember,
      and(
        eq(workspaceMember.workspaceId, collectionGrant.workspaceId),
        eq(workspaceMember.userId, collectionGrant.userId),
        eq(workspaceMember.status, "active"),
      ),
    )
    .innerJoin(user, eq(user.id, collectionGrant.userId))
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        eq(collectionGrant.role, "maintainer"),
        inArray(collectionGrant.collectionId, collectionIds),
      ),
    )
    .orderBy(asc(user.name), asc(user.id));
}
