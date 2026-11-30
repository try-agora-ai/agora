import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceRole, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { AgentCreation, AgentManagerFacts, CreationRule, SkillCreatorFacts } from "../policy/index.ts";
import { session, user, userPhoto, workspace, workspaceMember } from "./identity.schema.ts";
import { hasPhoto, photoVersionOf } from "./person-photo.repo.ts";

export type MemberRecord = {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  canManageAgents: boolean;
  /** ADR-0137: the version of the person's provider photo, `null` without one. */
  photoVersion: string | null;
};

const asRole = (role: string): WorkspaceRole => {
  // The check constraint on workspace_member.role allows only these three (ADR-0107).
  // Stryker disable next-line ConditionalExpression: the check constraint on the column keeps any other value out, so the throw below is never reached.
  if (role === "owner" || role === "manager" || role === "member") return role;
  throw new Error(`workspace_member.role has an unknown value: ${role}`);
};

const memberColumns = {
  userId: workspaceMember.userId,
  name: user.name,
  email: user.email,
  role: workspaceMember.role,
  canManageAgents: workspaceMember.canManageAgents,
  photoAt: userPhoto.updatedAt,
};

// Soft delete (ADR-0024): a removed person keeps the row, and no read or change reaches it.
const isActive = eq(workspaceMember.status, "active");

const toRecord = ({
  photoAt,
  ...row
}: {
  userId: string;
  name: string;
  email: string;
  role: string;
  canManageAgents: boolean;
  photoAt: Date | null;
}): MemberRecord => ({
  ...row,
  role: asRole(row.role),
  photoVersion: photoAt === null ? null : photoVersionOf(photoAt),
});

/** The people of the caller's workspace, in the order they joined. */
export async function listMemberRecords(db: Db | Tx, auth: WorkspaceScope): Promise<MemberRecord[]> {
  const rows = await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .leftJoin(userPhoto, and(eq(userPhoto.userId, workspaceMember.userId), hasPhoto))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), isActive))
    .orderBy(asc(workspaceMember.createdAt), asc(workspaceMember.id));
  return rows.map(toRecord);
}

async function findMemberRecord(db: Db | Tx, auth: AuthContext, userId: string): Promise<MemberRecord | undefined> {
  const [row] = await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .leftJoin(userPhoto, and(eq(userPhoto.userId, workspaceMember.userId), hasPhoto))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive))
    .limit(1);
  return row && toRecord(row);
}

/** Writes `auth`'s person as an Owner of their workspace. */
export async function insertOwner(tx: Tx, auth: AuthContext, id: string): Promise<void> {
  // created_at from the database, as for a person who joins through an invite: Members lists people by it.
  await tx.insert(workspaceMember).values({ id, workspaceId: auth.workspaceId, userId: auth.userId, role: "owner" });
}

/** Sets the person's role; `undefined` when they are not in the caller's workspace. */
export async function updateMemberRole(
  tx: Tx,
  auth: AuthContext,
  userId: string,
  role: WorkspaceRole,
): Promise<MemberRecord | undefined> {
  const [row] = await tx
    .update(workspaceMember)
    .set({ role })
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive))
    .returning({ userId: workspaceMember.userId });
  return row && findMemberRecord(tx, auth, row.userId);
}

/** Sets whether the person may create agents; `undefined` when they are not in the caller's workspace. */
export async function updateCanManageAgents(
  db: Db | Tx,
  auth: AuthContext,
  userId: string,
  allowed: boolean,
): Promise<MemberRecord | undefined> {
  const [row] = await db
    .update(workspaceMember)
    .set({ canManageAgents: allowed })
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive))
    .returning({ userId: workspaceMember.userId });
  return row && findMemberRecord(db, auth, row.userId);
}

/** The Owner of the caller's workspace who joined first, leaving `userId` out; `undefined` when there is none. */
export async function findOldestOwnerOtherThan(tx: Tx, auth: AuthContext, userId: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ userId: workspaceMember.userId })
    .from(workspaceMember)
    .where(
      and(
        inWorkspace(workspaceMember.workspaceId, auth),
        eq(workspaceMember.role, "owner"),
        ne(workspaceMember.userId, userId),
        isActive,
      ),
    )
    .orderBy(asc(workspaceMember.createdAt), asc(workspaceMember.id))
    .limit(1);
  return row?.userId;
}

/**
 * #304: each workspace with the Owner of it who joined first, across workspaces on purpose: only the reconciliation of
 * Room access, a command nobody runs in a workspace, reads it, to act in each one with an Owner's context. A workspace
 * left with no Owner (none can be, by the trigger of ADR-0026) would be left out.
 */
export async function dangerouslyListWorkspaceOwners(db: Db): Promise<Array<{ workspaceId: string; userId: string }>> {
  return db
    .selectDistinctOn([workspaceMember.workspaceId], {
      workspaceId: workspaceMember.workspaceId,
      userId: workspaceMember.userId,
    })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.role, "owner"), isActive))
    .orderBy(asc(workspaceMember.workspaceId), asc(workspaceMember.createdAt), asc(workspaceMember.id));
}

/**
 * Locks the caller's workspace row until the transaction ends, before any other row (ADR-0026, order of locks):
 * the changes to who is in the workspace, and with which role, take turns. `FOR NO KEY UPDATE` is the lock the
 * last-Owner trigger takes on the same row, so the change never has to upgrade it; it does not block inserts that
 * only reference the workspace (Rooms, members, invites).
 *
 * Returns the caller as they are after the lock, `undefined` when they are no longer in the workspace: the role in
 * `auth` was read when the request started, and a change that waited here may have taken it away (#153). No other
 * change of role or removal reaches the caller until the transaction ends, so the permission is decided with this.
 */
export async function lockWorkspaceAndReadCaller(tx: Tx, auth: AuthContext): Promise<AuthContext | undefined> {
  await tx.select({ id: workspace.id }).from(workspace).where(inWorkspace(workspace.id, auth)).for("no key update");
  const [row] = await tx
    .select({ role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, auth.userId), isActive));
  return row && { ...auth, role: asRole(row.role) };
}

/**
 * Takes the caller's workspace row `FOR SHARE` until the transaction ends (ADR-0026, order of locks): whoever puts a
 * person in a Room from their place in the workspace waits for a change to who is in it, and makes it wait.
 */
export async function holdWorkspace(tx: Tx, auth: AuthContext): Promise<void> {
  await tx.select({ id: workspace.id }).from(workspace).where(inWorkspace(workspace.id, auth)).for("share");
}

/**
 * Whether the person is an active member of the caller's workspace, read after taking the workspace row `FOR SHARE`
 * until the transaction ends (ADR-0026, order of locks). Putting a person in a Room calls it before locking the
 * Room: a removal in progress finishes first and the answer is `false`, and none starts until this transaction
 * ends. Entries share the lock, so they do not wait for each other.
 */
export async function holdActiveMembership(tx: Tx, auth: AuthContext, userId: string): Promise<boolean> {
  return (await holdActiveRole(tx, auth, userId)) !== null;
}

/**
 * The person's role in the caller's workspace (`null` when they are not in it), read under the same `FOR SHARE` hold
 * of the workspace row as `holdActiveMembership`: a change of role or a removal in progress finishes first, and none
 * starts until this transaction ends. An Owner joining a Room on their own decides on it (#21).
 */
export async function holdActiveRole(tx: Tx, auth: AuthContext, userId: string): Promise<WorkspaceRole | null> {
  await holdWorkspace(tx, auth);
  return findActiveRole(tx, auth, userId);
}

/**
 * ADR-0168: the person's role in the caller's workspace, their own row held `FOR SHARE` until the transaction ends: a
 * change of their role or their removal waits for it. Not the workspace's row, which a caller already holding a Room's
 * lock must not take after it (ADR-0026). `null` when they are no longer in it.
 */
export async function holdMemberRole(tx: Tx, auth: AuthContext, userId: string): Promise<WorkspaceRole | null> {
  const [row] = await tx
    .select({ role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive))
    .for("share");
  return row ? asRole(row.role) : null;
}

/**
 * The person's role in the caller's workspace as it is now, `null` when they are no longer in it. Read on every
 * reading of a Room, not taken from the session, so an Owner who loses the role stops reading at once (#21).
 */
export async function findActiveRole(db: Db | Tx, auth: AuthContext, userId: string): Promise<WorkspaceRole | null> {
  const [row] = await db
    .select({ role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive));
  return row ? asRole(row.role) : null;
}

/** #301: the roles of the people of `userIds` in the caller's workspace now; one no longer in it is left out. */
export async function findActiveRoles(
  db: Db | Tx,
  auth: AuthContext,
  userIds: readonly string[],
): Promise<Map<string, WorkspaceRole>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ userId: workspaceMember.userId, role: workspaceMember.role })
    .from(workspaceMember)
    .where(
      and(inWorkspace(workspaceMember.workspaceId, auth), inArray(workspaceMember.userId, [...userIds]), isActive),
    );
  return new Map(rows.map((row) => [row.userId, asRole(row.role)]));
}

/** The caller as the permissions to create agents and Skills see them, but for the groups, which the library reads. */
export type CreationFacts = Omit<AgentManagerFacts, "inAgentGroup"> & Omit<SkillCreatorFacts, "inSkillGroup">;

/**
 * The caller as the permissions to create agents and Skills see them, read after taking the workspace row `FOR SHARE`
 * until the transaction ends (ADR-0026, order of locks); `undefined` when they are no longer in the workspace. An Owner
 * who changes their role, their authorization or Governance takes that row first, so the catalog decides on what holds
 * when it writes, not on what the session said at the start of the request.
 */
export async function holdCreationFacts(tx: Tx, auth: AuthContext): Promise<CreationFacts | undefined> {
  await tx.select({ id: workspace.id }).from(workspace).where(inWorkspace(workspace.id, auth)).for("share");
  return findCreationFacts(tx, auth);
}

/** The caller as the permissions to create agents and Skills see them, without a lock: what the catalog shows them. */
export async function findCreationFacts(db: Db | Tx, auth: AuthContext): Promise<CreationFacts | undefined> {
  const [row] = await db
    .select({
      role: workspaceMember.role,
      canManageAgents: workspaceMember.canManageAgents,
      agentCreation: workspace.agentCreation,
      skillCreation: workspace.skillCreation,
    })
    .from(workspaceMember)
    .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, auth.userId), isActive));
  return row && { userId: auth.userId, ...row, role: asRole(row.role) };
}

/**
 * Takes the person out of the caller's workspace, keeping the row marked removed; `false` when they were not in it.
 * Their Room memberships are marked by the rooms module, in the same transaction.
 */
export async function markMemberRemoved(tx: Tx, auth: AuthContext, userId: string, now: Date): Promise<boolean> {
  const rows = await tx
    .update(workspaceMember)
    .set({ status: "removed", removedAt: now })
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive))
    .returning({ userId: workspaceMember.userId });
  return rows.length > 0;
}

/**
 * Puts a person removed from `workspaceId` back in it, in their kept row (room_member points to it), with `role`;
 * `false`, changing nothing, when they were not removed from it. Crosses workspaces on purpose: only the sample data
 * of a local machine calls it (#133), for a sample person someone removed from Members.
 */
export async function dangerouslyRestoreMember(
  db: Db,
  input: { userId: string; workspaceId: string; role: WorkspaceRole },
): Promise<boolean> {
  const rows = await db
    .update(workspaceMember)
    .set({ role: input.role, canManageAgents: false, status: "active", removedAt: null, createdAt: sql`now()` })
    .where(
      and(
        eq(workspaceMember.workspaceId, input.workspaceId),
        eq(workspaceMember.userId, input.userId),
        eq(workspaceMember.status, "removed"),
      ),
    )
    .returning({ userId: workspaceMember.userId });
  return rows.length > 0;
}

/**
 * Ends the person's sessions in the caller's workspace: those pointing at it, and those pointing at none, which
 * act in the person's only workspace (`resolveViewer`). They are marked expired, not deleted (ADR-0024): the login
 * library refuses an expired session on the next request, reading it from Postgres every time (ADR-0020), and
 * deletes it itself.
 */
export async function expireSessionsInWorkspace(tx: Tx, auth: AuthContext, userId: string, now: Date): Promise<void> {
  await tx
    .update(session)
    .set({ expiresAt: now })
    .where(
      and(
        eq(session.userId, userId),
        or(eq(session.activeWorkspaceId, auth.workspaceId), isNull(session.activeWorkspaceId)),
      ),
    );
}

// The trigger of migration 0005 raises with this constraint name when a change would leave no Owner.
const LAST_OWNER_CONSTRAINT = "workspace_member_last_owner";

/** Whether `error` is the database refusing to leave the workspace without an Owner. */
export function isLastOwnerRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === "object" && cause !== null && "constraint" in cause && cause.constraint === LAST_OWNER_CONSTRAINT
  );
}

/** Governance → "Who can create agents" and "Who can create Skills" of the caller's workspace (#948, #996). */
export type CreationRules = { agentCreation: AgentCreation; skillCreation: CreationRule };

/** The creation rules of the caller's workspace; `undefined` when it does not exist. */
export async function findCreationRules(db: Db | Tx, auth: AuthContext): Promise<CreationRules | undefined> {
  const [row] = await db
    .select({ agentCreation: workspace.agentCreation, skillCreation: workspace.skillCreation })
    .from(workspace)
    .where(inWorkspace(workspace.id, auth));
  return row;
}

/** Writes the creation rules of the caller's workspace; the caller took the workspace row first. */
export async function updateCreationRules(tx: Tx, auth: AuthContext, rules: CreationRules): Promise<void> {
  await tx.update(workspace).set(rules).where(inWorkspace(workspace.id, auth));
}
