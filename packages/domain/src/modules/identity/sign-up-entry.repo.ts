import { and, asc, eq, gt, gte, sql } from "drizzle-orm";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { invite, trialClaim, workspace, workspaceMember } from "./identity.schema.ts";

// #1413 (ADR-0173): what a person without a workspace may enter, read before they belong to any. Every function here
// crosses workspaces on purpose, hence `dangerously`: only the person's own sign-up calls them, with their address.

/** Whether `email` already took a Trial by creating a workspace on the web. */
export async function dangerouslyHasTrialClaim(db: Db | Tx, email: string): Promise<boolean> {
  // The email is unique: there is one claim or none.
  const claims = await db.$count(trialClaim, eq(trialClaim.email, email));
  return claims > 0;
}

/**
 * Records that `email` takes its Trial, in the transaction that creates the workspace; `false`, writing nothing, when
 * it already had one. The unique email decides under concurrency, so two creations at once take one Trial.
 */
export async function dangerouslyClaimTrial(
  tx: Tx,
  values: { email: string; userId: string; now: Date },
): Promise<boolean> {
  const rows = await tx
    .insert(trialClaim)
    .values({ id: uuidv7(values.now), email: values.email, userId: values.userId, createdAt: values.now })
    .onConflictDoNothing({ target: trialClaim.email })
    .returning({ id: trialClaim.id });
  return rows.length > 0;
}

/**
 * Holds the daily budget of new Trials until the transaction ends: creations that reach it wait for each other, so
 * the count of the Trials given and the one this creation takes are read and written as one step.
 */
export async function dangerouslyLockTrialBudget(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('agora.trial_claim.budget'))`);
}

/** How many Trials were given from `since` on, every address together. */
export async function dangerouslyCountTrialClaimsSince(tx: Tx, since: Date): Promise<number> {
  return tx.$count(trialClaim, gte(trialClaim.createdAt, since));
}

export type PendingInviteFor = { inviteId: string; workspaceId: string; workspaceName: string };

const isOpenAt = (email: string, now: Date) =>
  and(eq(invite.email, email), eq(invite.status, "pending"), gt(invite.expiresAt, now));

/** The members' invites still open for `email`, in any workspace, the oldest first. */
export async function dangerouslyListPendingInvitesFor(
  db: Db | Tx,
  email: string,
  now: Date,
): Promise<PendingInviteFor[]> {
  return db
    .select({ inviteId: invite.id, workspaceId: invite.workspaceId, workspaceName: workspace.name })
    .from(invite)
    .innerJoin(workspace, eq(workspace.id, invite.workspaceId))
    .where(isOpenAt(email, now))
    .orderBy(asc(invite.createdAt), asc(invite.id));
}

/**
 * The open invite for `email` to `workspaceId`, held `FOR UPDATE` until the transaction ends, so that joining by it
 * and by its link at once uses it once.
 */
export async function dangerouslyLockPendingInviteFor(
  tx: Tx,
  email: string,
  workspaceId: string,
  now: Date,
): Promise<PendingInviteFor | undefined> {
  const [row] = await tx
    .select({ inviteId: invite.id, workspaceId: invite.workspaceId, workspaceName: workspace.name })
    .from(invite)
    .innerJoin(workspace, eq(workspace.id, invite.workspaceId))
    .where(and(isOpenAt(email, now), eq(invite.workspaceId, workspaceId)))
    .limit(1)
    .for("update", { of: invite });
  return row;
}

/**
 * The person joins `workspaceId` as a member, in the caller's transaction; `false`, changing nothing, when they are
 * already in it. A person removed from it comes back in their kept row, as by an invite's link.
 */
export async function dangerouslyJoinAsMember(
  tx: Tx,
  workspaceId: string,
  userId: string,
  now: Date,
): Promise<boolean> {
  // created_at from the database, as for the Owner the login library writes: Members lists people by it.
  const joined = await tx
    .insert(workspaceMember)
    .values({ id: uuidv7(now), workspaceId, userId, role: "member" })
    .onConflictDoUpdate({
      target: [workspaceMember.workspaceId, workspaceMember.userId],
      set: { role: "member", canManageAgents: false, status: "active", removedAt: null, createdAt: sql`now()` },
      setWhere: eq(workspaceMember.status, "removed"),
    })
    .returning({ id: workspaceMember.id });
  return joined.length > 0;
}

/** The invite locked by `dangerouslyLockPendingInviteFor` served the person who joined by it. */
export async function dangerouslyMarkInviteAccepted(tx: Tx, inviteId: string): Promise<void> {
  await tx.update(invite).set({ status: "accepted" }).where(eq(invite.id, inviteId));
}
