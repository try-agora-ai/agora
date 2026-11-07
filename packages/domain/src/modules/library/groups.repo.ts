import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { workspaceMember } from "../identity/index.ts";
import { collection, collectionGroupGrant, workspaceGroup, workspaceGroupMember } from "./library.schema.ts";

export type GroupRecord = { id: string; name: string; createdAt: Date };
export type GroupGrantRecord = {
  groupId: string;
  collectionId: string;
  role: "reader" | "maintainer";
  grantedBy: string;
  grantedAt: Date;
};

const NAME_CONSTRAINT = "workspace_group_workspace_id_name_active_key";
const groupColumns = { id: workspaceGroup.id, name: workspaceGroup.name, createdAt: workspaceGroup.createdAt };
const activeGroup = (auth: AuthContext) =>
  and(inWorkspace(workspaceGroup.workspaceId, auth), eq(workspaceGroup.status, "active"));
const activeMembership = (auth: AuthContext, groupId: string) =>
  and(
    inWorkspace(workspaceGroupMember.workspaceId, auth),
    eq(workspaceGroupMember.status, "active"),
    eq(workspaceGroupMember.groupId, groupId),
  );
const activeGroupGrant = (auth: AuthContext) =>
  and(inWorkspace(collectionGroupGrant.workspaceId, auth), eq(collectionGroupGrant.status, "active"));
const asRole = (role: string): "reader" | "maintainer" => (role === "maintainer" ? "maintainer" : "reader");

export async function insertGroup(tx: Tx, auth: AuthContext, values: { id: string; name: string; now: Date }) {
  await tx.insert(workspaceGroup).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    name: values.name,
    createdBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

/** The unique index refused the name: two creations or renames with the same name raced. Drizzle wraps Postgres's error. */
export function isGroupNameConflict(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Object && Reflect.get(cause, "constraint") === NAME_CONSTRAINT;
}

/**
 * ADR-0105: the active group, its row held `FOR UPDATE` until the transaction ends. Every change of the group, of who
 * is in it or of its grants takes it right after the workspace's row, so the people and the Collections it reads stay
 * as they are until it commits.
 */
export async function lockGroup(tx: Tx, auth: AuthContext, groupId: string): Promise<GroupRecord | undefined> {
  const [row] = await tx
    .select(groupColumns)
    .from(workspaceGroup)
    .where(and(activeGroup(auth), eq(workspaceGroup.id, groupId)))
    .for("update");
  return row;
}

export async function findGroup(db: Db | Tx, auth: AuthContext, groupId: string): Promise<GroupRecord | undefined> {
  const [row] = await db
    .select(groupColumns)
    .from(workspaceGroup)
    .where(and(activeGroup(auth), eq(workspaceGroup.id, groupId)));
  return row;
}

/** The active groups of the workspace, by name. */
export async function listGroupRecords(db: Db | Tx, auth: AuthContext): Promise<GroupRecord[]> {
  return db
    .select(groupColumns)
    .from(workspaceGroup)
    .where(activeGroup(auth))
    .orderBy(asc(sql`lower(${workspaceGroup.name})`), asc(workspaceGroup.id));
}

export async function setGroupName(tx: Tx, auth: AuthContext, groupId: string, name: string): Promise<void> {
  await tx
    .update(workspaceGroup)
    .set({ name })
    .where(and(activeGroup(auth), eq(workspaceGroup.id, groupId)));
}

export async function markGroupRemoved(tx: Tx, auth: AuthContext, groupId: string, now: Date): Promise<void> {
  await tx
    .update(workspaceGroup)
    .set({ status: "removed", removedAt: now })
    .where(and(activeGroup(auth), eq(workspaceGroup.id, groupId)));
}

/** Who is in the group now, by id; a person who left the workspace stays in it (ADR-0024), without access. */
export async function listGroupMemberIds(db: Db | Tx, auth: AuthContext, groupId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: workspaceGroupMember.userId })
    .from(workspaceGroupMember)
    .where(activeMembership(auth, groupId))
    .orderBy(asc(workspaceGroupMember.userId));
  return rows.map((row) => row.userId);
}

/** Who of the workspace now is in each of its active groups; a person who left stays in it, uncounted (ADR-0024). */
export async function listMembersOfGroups(db: Db | Tx, auth: AuthContext): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ groupId: workspaceGroupMember.groupId, userId: workspaceGroupMember.userId })
    .from(workspaceGroupMember)
    .innerJoin(
      workspaceMember,
      and(
        eq(workspaceMember.workspaceId, workspaceGroupMember.workspaceId),
        eq(workspaceMember.userId, workspaceGroupMember.userId),
        eq(workspaceMember.status, "active"),
      ),
    )
    .where(and(inWorkspace(workspaceGroupMember.workspaceId, auth), eq(workspaceGroupMember.status, "active")));
  const members = new Map<string, string[]>();
  for (const row of rows) members.set(row.groupId, [...(members.get(row.groupId) ?? []), row.userId]);
  return members;
}

export async function insertGroupMember(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; groupId: string; userId: string; now: Date },
): Promise<void> {
  await tx.insert(workspaceGroupMember).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    groupId: values.groupId,
    userId: values.userId,
    addedBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

/** Takes the people of `userIds`, or everyone when omitted, out of the group. */
export async function markGroupMembersRemoved(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; userIds?: readonly string[]; now: Date },
): Promise<void> {
  await tx
    .update(workspaceGroupMember)
    .set({ status: "removed", removedAt: input.now })
    .where(
      and(
        activeMembership(auth, input.groupId),
        input.userIds && inArray(workspaceGroupMember.userId, [...input.userIds]),
      ),
    );
}

/** The group's active grants, by Collection id; a removed Collection's included, as for a person's (ADR-0053). */
export async function listGrantsOfGroup(db: Db | Tx, auth: AuthContext, groupId: string): Promise<GroupGrantRecord[]> {
  const rows = await db
    .select({
      groupId: collectionGroupGrant.groupId,
      collectionId: collectionGroupGrant.collectionId,
      role: collectionGroupGrant.role,
      grantedBy: collectionGroupGrant.grantedBy,
      grantedAt: collectionGroupGrant.createdAt,
    })
    .from(collectionGroupGrant)
    .where(and(activeGroupGrant(auth), eq(collectionGroupGrant.groupId, groupId)))
    .orderBy(asc(collectionGroupGrant.collectionId));
  return rows.map((row) => ({ ...row, role: asRole(row.role) }));
}

/** The active grants of active groups to the Collection, the oldest first. */
export async function listGroupGrantsOfCollection(
  db: Db | Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<GroupGrantRecord[]> {
  const rows = await db
    .select({
      groupId: collectionGroupGrant.groupId,
      collectionId: collectionGroupGrant.collectionId,
      role: collectionGroupGrant.role,
      grantedBy: collectionGroupGrant.grantedBy,
      grantedAt: collectionGroupGrant.createdAt,
    })
    .from(collectionGroupGrant)
    .innerJoin(
      workspaceGroup,
      and(
        eq(workspaceGroup.workspaceId, collectionGroupGrant.workspaceId),
        eq(workspaceGroup.id, collectionGroupGrant.groupId),
        eq(workspaceGroup.status, "active"),
      ),
    )
    .where(and(activeGroupGrant(auth), eq(collectionGroupGrant.collectionId, collectionId)))
    .orderBy(asc(collectionGroupGrant.createdAt), asc(collectionGroupGrant.id));
  return rows.map((row) => ({ ...row, role: asRole(row.role) }));
}

export async function insertGroupGrant(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; groupId: string; collectionId: string; role: "reader" | "maintainer"; now: Date },
): Promise<void> {
  await tx.insert(collectionGroupGrant).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    groupId: values.groupId,
    collectionId: values.collectionId,
    role: values.role,
    grantedBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

export async function setGroupGrantRole(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; collectionId: string; role: "reader" | "maintainer" },
): Promise<void> {
  await tx
    .update(collectionGroupGrant)
    .set({ role: input.role })
    .where(
      and(
        activeGroupGrant(auth),
        eq(collectionGroupGrant.groupId, input.groupId),
        eq(collectionGroupGrant.collectionId, input.collectionId),
      ),
    );
}

/** Marks revoked the group's grants, only to `collectionIds` when given. */
export async function markGroupGrantsRevoked(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; collectionIds?: readonly string[]; now: Date },
): Promise<void> {
  await tx
    .update(collectionGroupGrant)
    .set({ status: "revoked", revokedAt: input.now })
    .where(
      and(
        activeGroupGrant(auth),
        eq(collectionGroupGrant.groupId, input.groupId),
        input.collectionIds && inArray(collectionGroupGrant.collectionId, [...input.collectionIds]),
      ),
    );
}

/**
 * The changed Collections `FOR UPDATE` and the other ones the change reads `FOR SHARE`, in one pass by id, whatever
 * their status (ADR-0054, ADR-0091): a group's grant to a removed Collection still counts in a Room's requirement.
 */
export async function lockCollectionsForGroupChange(
  tx: Tx,
  auth: AuthContext,
  input: { changed: readonly string[]; read: readonly string[] },
): Promise<void> {
  const changed = new Set(input.changed);
  for (const id of [...new Set([...input.changed, ...input.read])].sort()) {
    await tx
      .select({ id: collection.id })
      .from(collection)
      .where(and(inWorkspace(collection.workspaceId, auth), eq(collection.id, id)))
      .for(changed.has(id) ? "update" : "share");
  }
}
