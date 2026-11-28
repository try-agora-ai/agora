import { and, asc, eq, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { invite, user, workspace, workspaceMember } from "./identity.schema.ts";

type StoredStatus = "pending" | "accepted" | "revoked";

/** An invite as stored; `expired` is not a stored status (ADR-0026), see `statusAt`. */
export type InviteRecord = { id: string; email: string; status: StoredStatus; expiresAt: Date; inviterName: string };

/** An open invite as Members shows it. */
export type InviteView = Omit<InviteRecord, "status"> & { status: "pending" | "expired" };

const asStatus = (status: string): StoredStatus => {
  // The check constraint on invite.status allows only these three.
  if (status === "pending" || status === "accepted" || status === "revoked") return status;
  throw new Error(`invite.status has an unknown value: ${status}`);
};

/** A pending invite is expired from `expires_at` on. */
export const isExpired = (record: { expiresAt: Date }, now: Date): boolean => record.expiresAt <= now;

export const toInviteView = (record: InviteRecord, now: Date): InviteView => ({
  ...record,
  status: isExpired(record, now) ? "expired" : "pending",
});

const inviteColumns = {
  id: invite.id,
  email: invite.email,
  status: invite.status,
  expiresAt: invite.expiresAt,
  inviterName: user.name,
};

const toRecord = (row: { id: string; email: string; status: string; expiresAt: Date; inviterName: string }) => ({
  ...row,
  status: asStatus(row.status),
});

export async function findInvite(db: Db | Tx, auth: AuthContext, inviteId: string): Promise<InviteRecord | undefined> {
  const [row] = await db
    .select(inviteColumns)
    .from(invite)
    .innerJoin(user, eq(user.id, invite.inviterId))
    .where(and(inWorkspace(invite.workspaceId, auth), eq(invite.id, inviteId)))
    .limit(1);
  return row && toRecord(row);
}

/** The invites of the caller's workspace still waiting for an answer, expired ones included. */
export async function listPendingInvites(db: Db, auth: AuthContext): Promise<InviteRecord[]> {
  const rows = await db
    .select(inviteColumns)
    .from(invite)
    .innerJoin(user, eq(user.id, invite.inviterId))
    .where(and(inWorkspace(invite.workspaceId, auth), eq(invite.status, "pending")))
    .orderBy(asc(invite.createdAt), asc(invite.id));
  return rows.map(toRecord);
}

/** Whether a person of the caller's workspace signs in with `email`. */
export async function isEmailOfMember(db: Db | Tx, auth: AuthContext, email: string): Promise<boolean> {
  const [row] = await db
    .select({ userId: workspaceMember.userId })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(
      and(
        inWorkspace(workspaceMember.workspaceId, auth),
        eq(workspaceMember.status, "active"),
        sql`lower(${user.email}) = ${email}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Creates the pending invite of `email`, or renews the one that exists: a new token and a new expiry, the same
 * row. The partial unique index makes it one statement that holds when two Owners invite at once.
 */
export async function upsertPendingInvite(
  tx: Tx,
  auth: AuthContext,
  values: { email: string; tokenHash: string; expiresAt: Date; now: Date },
): Promise<{ id: string; created: boolean }> {
  const [row] = await tx
    .insert(invite)
    .values({
      id: uuidv7(values.now),
      workspaceId: auth.workspaceId,
      email: values.email,
      role: "member",
      status: "pending",
      inviterId: auth.userId,
      tokenHash: values.tokenHash,
      expiresAt: values.expiresAt,
      createdAt: values.now,
    })
    .onConflictDoUpdate({
      target: [invite.workspaceId, invite.email],
      targetWhere: sql`${invite.status} = 'pending'`,
      set: { tokenHash: values.tokenHash, expiresAt: values.expiresAt },
    })
    // xmax is 0 only on a row this statement inserted.
    .returning({ id: invite.id, created: sql<boolean>`(xmax = 0)` });
  if (!row) throw new Error("upsert into invite returned no row");
  return row;
}

/** Gives a pending invite a new token and expiry; `false` when it is not pending in the caller's workspace. */
export async function renewPendingInvite(
  db: Db,
  auth: AuthContext,
  inviteId: string,
  values: { tokenHash: string; expiresAt: Date },
): Promise<boolean> {
  const rows = await db
    .update(invite)
    .set(values)
    .where(and(inWorkspace(invite.workspaceId, auth), eq(invite.id, inviteId), eq(invite.status, "pending")))
    .returning({ id: invite.id });
  return rows.length > 0;
}

/** Revokes a pending invite; `false` when it is not pending in the caller's workspace. */
export async function revokePendingInvite(db: Db, auth: AuthContext, inviteId: string): Promise<boolean> {
  const rows = await db
    .update(invite)
    .set({ status: "revoked" })
    .where(and(inWorkspace(invite.workspaceId, auth), eq(invite.id, inviteId), eq(invite.status, "pending")))
    .returning({ id: invite.id });
  return rows.length > 0;
}

/** An invite found by its link, with what the acceptance screen shows. */
export type InviteByToken = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  inviterName: string;
  email: string;
  status: StoredStatus;
  expiresAt: Date;
};

/**
 * The invite whose link carries the token of `tokenHash`, in any workspace: the person opening it does not
 * belong to the workspace yet, so there is no workspace to filter by. The token is the proof of access.
 * `lock` takes the invite row until the transaction ends, so that one invite is accepted once.
 */
export async function dangerouslyFindInviteByTokenHash(
  db: Db | Tx,
  tokenHash: string,
  { lock = false } = {},
): Promise<InviteByToken | undefined> {
  const query = db
    .select({
      id: invite.id,
      workspaceId: invite.workspaceId,
      workspaceName: workspace.name,
      workspaceSlug: workspace.slug,
      inviterName: user.name,
      email: invite.email,
      status: invite.status,
      expiresAt: invite.expiresAt,
    })
    .from(invite)
    .innerJoin(workspace, eq(workspace.id, invite.workspaceId))
    .innerJoin(user, eq(user.id, invite.inviterId))
    .where(eq(invite.tokenHash, tokenHash))
    .limit(1);
  const [row] = lock ? await query.for("update", { of: invite }) : await query;
  return row && { ...row, status: asStatus(row.status) };
}

/**
 * The person joins the invite's workspace as a member and the invite becomes accepted, in the caller's
 * transaction; `false`, changing nothing, when they are already in it. Crosses workspaces on purpose: the person
 * is not in it until this commits.
 */
export async function dangerouslyJoinThroughInvite(
  tx: Tx,
  found: Pick<InviteByToken, "id" | "workspaceId">,
  userId: string,
  now: Date,
): Promise<boolean> {
  // created_at from the database, as for the Owner the login library writes: Members lists people by it.
  const joined = await tx
    .insert(workspaceMember)
    .values({ id: uuidv7(now), workspaceId: found.workspaceId, userId, role: "member" })
    // A person removed from this workspace comes back in their kept row (it is what room_member points to), as a
    // member who joins now. Their removal stays in the audit log and in their removed Room memberships.
    .onConflictDoUpdate({
      target: [workspaceMember.workspaceId, workspaceMember.userId],
      set: { role: "member", canManageAgents: false, status: "active", removedAt: null, createdAt: sql`now()` },
      setWhere: eq(workspaceMember.status, "removed"),
    })
    .returning({ id: workspaceMember.id });
  if (joined.length === 0) return false;
  await tx.update(invite).set({ status: "accepted" }).where(eq(invite.id, found.id));
  return true;
}

// #9: a person belongs to one workspace; the unique index on the active rows of workspace_member (migration 0005) is what holds it under concurrency.
const ONE_WORKSPACE_PER_PERSON = "workspace_member_user_id_key";

/** Whether `error` is the database refusing a second workspace for the person: another acceptance won the race. */
export function isSecondWorkspaceRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "constraint" in cause &&
    cause.constraint === ONE_WORKSPACE_PER_PERSON
  );
}

/** Launch pack: whether the workspace invited someone or has a second person, for "Invite a teammate". */
export async function hasTeammates(db: Db | Tx, auth: WorkspaceScope): Promise<boolean> {
  const [invites, members] = await Promise.all([
    db.$count(invite, inWorkspace(invite.workspaceId, auth)),
    db.$count(workspaceMember, inWorkspace(workspaceMember.workspaceId, auth)),
  ]);
  return invites > 0 || members > 1;
}
