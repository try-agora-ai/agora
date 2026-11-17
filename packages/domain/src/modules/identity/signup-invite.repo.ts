import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { SignUpInviteState } from "../policy/index.ts";
import { signupInvite, user, waitlistEntry } from "./identity.schema.ts";

// ADR-0127: sign-up invites and the waitlist are global, as `user`: they exist before any workspace. Every function
// here crosses workspaces on purpose, hence `dangerously`; only the operator's command and the person's own sign-up
// read them.

export type SignupInviteRecord = SignUpInviteState & { id: string; email: string; createdAt: Date };

const columns = {
  id: signupInvite.id,
  email: signupInvite.email,
  status: signupInvite.status,
  expiresAt: signupInvite.expiresAt,
  createdAt: signupInvite.createdAt,
};

/**
 * The sign-up invite of `email` that decides: the pending one when there is one (at most one, by the unique index),
 * otherwise the latest.
 * `lock` holds it until the transaction ends, so that two creations at once use it once.
 */
export async function dangerouslyFindSignupInvite(
  db: Db | Tx,
  email: string,
  options: { lock?: boolean } = {},
): Promise<SignupInviteRecord | undefined> {
  const query = db
    .select(columns)
    .from(signupInvite)
    .where(eq(signupInvite.email, email))
    .orderBy(sql`${signupInvite.status} = 'pending' desc`, desc(signupInvite.createdAt), desc(signupInvite.id))
    .limit(1);
  const [row] = await (options.lock ? query.for("update") : query);
  return row;
}

/** Issues a pending sign-up invite to `email`, or renews the pending one with the new expiry. */
export async function dangerouslyUpsertPendingSignupInvite(
  db: Db,
  values: { email: string; expiresAt: Date; now: Date },
): Promise<{ record: SignupInviteRecord; created: boolean }> {
  const [row] = await db
    .insert(signupInvite)
    .values({
      id: uuidv7(values.now),
      email: values.email,
      status: "pending",
      expiresAt: values.expiresAt,
      createdAt: values.now,
    })
    .onConflictDoUpdate({
      target: signupInvite.email,
      targetWhere: sql`${signupInvite.status} = 'pending'`,
      set: { expiresAt: values.expiresAt },
    })
    // xmax is 0 only on a row this statement inserted.
    .returning({ ...columns, created: sql<boolean>`(xmax = 0)` });
  if (!row) throw new Error("upsert into signup_invite returned no row");
  const { created, ...record } = row;
  return { record, created };
}

/** Marks the pending sign-up invite of `email` revoked; `false` when it had none. */
export async function dangerouslyRevokeSignupInvite(db: Db, email: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(signupInvite)
    .set({ status: "revoked", revokedAt: now })
    .where(and(eq(signupInvite.email, email), eq(signupInvite.status, "pending")))
    .returning({ id: signupInvite.id });
  return rows.length > 0;
}

/** The invite, locked by `dangerouslyFindSignupInvite`, served the workspace `userId` just created. */
export async function dangerouslyUseSignupInvite(tx: Tx, inviteId: string, userId: string, now: Date): Promise<void> {
  await tx
    .update(signupInvite)
    .set({ status: "used", usedBy: userId, usedAt: now })
    .where(and(eq(signupInvite.id, inviteId), eq(signupInvite.status, "pending")));
}

/** Every sign-up invite, oldest first: what the operator's command lists. */
export async function dangerouslyListSignupInvites(db: Db): Promise<SignupInviteRecord[]> {
  return db.select(columns).from(signupInvite).orderBy(asc(signupInvite.createdAt), asc(signupInvite.id));
}

/** The address and its confirmation as the login library keeps them, read under the creation's transaction. */
export async function dangerouslyFindEmailOfUser(
  db: Db | Tx,
  userId: string,
): Promise<{ email: string; emailVerified: boolean } | undefined> {
  const [row] = await db
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row;
}

/** Puts the person on the waitlist; `false` when they already were. */
export async function dangerouslyInsertWaitlistEntry(db: Db, userId: string, now: Date): Promise<boolean> {
  const rows = await db
    .insert(waitlistEntry)
    .values({ id: uuidv7(now), userId, createdAt: now })
    .onConflictDoNothing({ target: waitlistEntry.userId })
    .returning({ id: waitlistEntry.id });
  return rows.length > 0;
}

export async function dangerouslyIsOnWaitlist(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: waitlistEntry.id })
    .from(waitlistEntry)
    .where(eq(waitlistEntry.userId, userId))
    .limit(1);
  return row !== undefined;
}

export type WaitlistEntryView = { email: string; name: string; createdAt: Date };

/** Who asked for a sign-up invite, oldest first: what the operator's command lists. */
export async function dangerouslyListWaitlist(db: Db): Promise<WaitlistEntryView[]> {
  return db
    .select({ email: user.email, name: user.name, createdAt: waitlistEntry.createdAt })
    .from(waitlistEntry)
    .innerJoin(user, eq(user.id, waitlistEntry.userId))
    .orderBy(asc(waitlistEntry.createdAt), asc(waitlistEntry.id));
}
