import { and, asc, eq, isNull, ne, or } from "drizzle-orm";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { session, user, workspace, workspaceMember } from "./identity.schema.ts";

export type MemberRecord = {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  canManageAgents: boolean;
};

const asRole = (role: string): WorkspaceRole => {
  // The check constraint on workspace_member.role allows only these two.
  if (role === "owner" || role === "member") return role;
  throw new Error(`workspace_member.role has an unknown value: ${role}`);
};

const memberColumns = {
  userId: workspaceMember.userId,
  name: user.name,
  email: user.email,
  role: workspaceMember.role,
  canManageAgents: workspaceMember.canManageAgents,
};

// Soft delete (ADR-0024): a removed person keeps the row, and no read or change reaches it.
const isActive = eq(workspaceMember.status, "active");

const toRecord = (row: { userId: string; name: string; email: string; role: string; canManageAgents: boolean }) => ({
  ...row,
  role: asRole(row.role),
});

/** The people of the caller's workspace, in the order they joined. */
export async function listMemberRecords(db: Db, auth: AuthContext): Promise<MemberRecord[]> {
  const rows = await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), isActive))
    .orderBy(asc(workspaceMember.createdAt), asc(workspaceMember.id));
  return rows.map(toRecord);
}

async function findMemberRecord(db: Db | Tx, auth: AuthContext, userId: string): Promise<MemberRecord | undefined> {
  const [row] = await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), eq(workspaceMember.userId, userId), isActive))
    .limit(1);
  return row && toRecord(row);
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
  db: Db,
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
 * Locks the caller's workspace row until the transaction ends, so the removals of one workspace take turns
 * (ADR-0026). `FOR NO KEY UPDATE` is the lock the last-Owner trigger takes on the same row, so a removal never has
 * to upgrade it; it does not block inserts that only reference the workspace (Rooms, members, invites).
 */
export async function lockWorkspace(tx: Tx, auth: AuthContext): Promise<void> {
  await tx.select({ id: workspace.id }).from(workspace).where(inWorkspace(workspace.id, auth)).for("no key update");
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
