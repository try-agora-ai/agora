import { and, asc, count, eq, inArray, isNull, ne, or, type SQL } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { user, workspaceMember } from "../identity/index.ts";
import { collectionGrant } from "./library.schema.ts";

/** An active grant: who has access, who granted it and when. */
export type GrantRecord = { userId: string; grantedBy: string; grantedAt: Date; role: string };

const isActive = eq(collectionGrant.status, "active");
// ADR-0105: a grant given to the person, not derived from a group; only these are granted, changed and revoked one by one.
const isOwnGrant = isNull(collectionGrant.groupId);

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
  // ADR-0105: a grant of their own and one through a group to the same Collection read as one.
  const rows = await db
    .selectDistinct({ collectionId: collectionGrant.collectionId })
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
    .selectDistinct({ userId: collectionGrant.userId, collectionId: collectionGrant.collectionId })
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
  return [...new Set(rows.map((row) => row.collectionId))];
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
 * ADR-0105, ADR-0091: one pass by id over the active grants of `userIds` (the group's people and the Rooms' other
 * members). Only the rows the group's change rewrites, the ones derived from `groupId` to `collectionIds`, go for update;
 * every other one, theirs included, for share. Taking all of a group's people's grants for update would close the
 * cycle of ADR-0091 with an edit by one of them, which holds their own for share before reading the others'. A row the
 * change inserts needs no lock: the group's and the Collection's rows already serialize whoever writes it.
 */
export async function lockGrantsForGroupChange(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; collectionIds: readonly string[]; userIds: readonly string[] },
): Promise<void> {
  const grants = await tx
    .select({ id: collectionGrant.id, groupId: collectionGrant.groupId, collectionId: collectionGrant.collectionId })
    .from(collectionGrant)
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        inArray(collectionGrant.userId, [...input.userIds]),
      ),
    )
    .orderBy(asc(collectionGrant.id));
  for (const grant of grants) {
    const rewritten = grant.groupId === input.groupId && input.collectionIds.includes(grant.collectionId);
    await lockGrants(
      tx,
      and(inWorkspace(collectionGrant.workspaceId, auth), isActive, eq(collectionGrant.id, grant.id)),
      rewritten ? "update" : "share",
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

/** The active grants given to people one by one, the oldest first; a group's are listed with the group (ADR-0105). */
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
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        isOwnGrant,
        eq(collectionGrant.collectionId, collectionId),
      ),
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
        isOwnGrant,
        eq(collectionGrant.collectionId, input.collectionId),
        eq(collectionGrant.userId, input.userId),
      ),
    )
    .returning({ id: collectionGrant.id });
  return rows.length > 0;
}

/** How many grants given to people one by one are active: the source of the "active grants" metric (ADR-0105). */
export async function countActiveGrants(db: Db | Tx, auth: AuthContext): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(collectionGrant)
    .where(and(inWorkspace(collectionGrant.workspaceId, auth), isActive, isOwnGrant));
  return row?.n ?? 0;
}

/**
 * The role of the grant given to the person, not through a group (ADR-0105). The caller already holds the Collection
 * for changes, which serialize all grant writers.
 */
export async function findOwnGrantRole(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
  userId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ role: collectionGrant.role })
    .from(collectionGrant)
    .where(and(ofPerson(auth, userId), isOwnGrant, eq(collectionGrant.collectionId, collectionId)))
    .limit(1);
  return row?.role;
}

/** Whether the person maintains the Collection through any active grant, their own or a group's (ADR-0105). */
export async function isMaintainerOf(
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
        ofPerson(auth, userId),
        eq(collectionGrant.collectionId, collectionId),
        eq(collectionGrant.role, "maintainer"),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function setGrantRole(
  tx: Tx,
  auth: AuthContext,
  input: { collectionId: string; userId: string; role: "reader" | "maintainer" },
): Promise<void> {
  await tx
    .update(collectionGrant)
    .set({ role: input.role })
    .where(and(ofPerson(auth, input.userId), isOwnGrant, eq(collectionGrant.collectionId, input.collectionId)));
}

/** Readers may learn who maintains the Collection they already see; departed people are not listed. */
export async function listMaintainers(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<Array<{ collectionId: string; id: string; name: string }>> {
  if (collectionIds.length === 0) return [];
  return db
    .selectDistinct({ collectionId: collectionGrant.collectionId, id: user.id, name: user.name })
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

/** ADR-0105: a derived grant per person and Collection through the group, with the role of the group's grant. */
export async function insertGroupGrants(
  tx: Tx,
  auth: AuthContext,
  input: {
    groupId: string;
    grants: ReadonlyArray<{ id: string; collectionId: string; userId: string; role: "reader" | "maintainer" }>;
    now: Date;
  },
): Promise<void> {
  if (input.grants.length === 0) return;
  await tx.insert(collectionGrant).values(
    input.grants.map((grant) => ({
      ...grant,
      workspaceId: auth.workspaceId,
      groupId: input.groupId,
      grantedBy: auth.userId,
      createdAt: input.now,
      status: "active",
    })),
  );
}

/**
 * ADR-0105: marks revoked the active grants derived from the group, only to `collectionIds` and of `userIds` when
 * given; answers which ones it revoked.
 */
export async function revokeGroupGrants(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; collectionIds?: readonly string[]; userIds?: readonly string[]; now: Date },
): Promise<Array<{ collectionId: string; userId: string }>> {
  return tx
    .update(collectionGrant)
    .set({ status: "revoked", revokedBy: auth.userId, revokedAt: input.now })
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        eq(collectionGrant.groupId, input.groupId),
        input.collectionIds && inArray(collectionGrant.collectionId, [...input.collectionIds]),
        input.userIds && inArray(collectionGrant.userId, [...input.userIds]),
      ),
    )
    .returning({ collectionId: collectionGrant.collectionId, userId: collectionGrant.userId });
}

/** ADR-0105: the role of every active grant derived from the group's grant to the Collection. */
export async function setGroupGrantsRole(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; collectionId: string; role: "reader" | "maintainer" },
): Promise<void> {
  await tx
    .update(collectionGrant)
    .set({ role: input.role })
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        eq(collectionGrant.groupId, input.groupId),
        eq(collectionGrant.collectionId, input.collectionId),
      ),
    );
}

/** ADR-0105: the Collections each of `userIds` holds an active grant to other than through the group. */
export async function findGrantedCollectionIdsBesidesGroup(
  db: Db | Tx,
  auth: AuthContext,
  userIds: readonly string[],
  groupId: string,
): Promise<Map<string, Set<string>>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .selectDistinct({ userId: collectionGrant.userId, collectionId: collectionGrant.collectionId })
    .from(collectionGrant)
    .where(
      and(
        inWorkspace(collectionGrant.workspaceId, auth),
        isActive,
        inArray(collectionGrant.userId, [...userIds]),
        or(isOwnGrant, ne(collectionGrant.groupId, groupId)),
      ),
    );
  const granted = new Map<string, Set<string>>();
  for (const row of rows) granted.set(row.userId, (granted.get(row.userId) ?? new Set()).add(row.collectionId));
  return granted;
}
