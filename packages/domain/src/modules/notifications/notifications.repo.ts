import { and, eq, inArray, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { PushSubscriptionTarget } from "../../ports/web-push.ts";
import { pushSubscription } from "./notifications.schema.ts";

/**
 * Keeps the caller's browser subscription. The same endpoint subscribed again (keys rotated, or another person signed
 * in on the same browser) takes the new keys and the new person: a browser delivers to whoever subscribed it last.
 */
export async function upsertPushSubscription(
  db: Db | Tx,
  auth: AuthContext,
  input: PushSubscriptionTarget & { id: string; createdAt: Date },
): Promise<void> {
  await db
    .insert(pushSubscription)
    .values({ ...input, workspaceId: auth.workspaceId, userId: auth.userId })
    .onConflictDoUpdate({
      target: [pushSubscription.workspaceId, pushSubscription.endpoint],
      set: { userId: auth.userId, p256dh: input.p256dh, auth: input.auth },
    });
}

/** Forgets the caller's subscription of that endpoint; another person's is left alone. */
export async function deletePushSubscriptionOfCaller(db: Db | Tx, auth: AuthContext, endpoint: string): Promise<void> {
  await db
    .delete(pushSubscription)
    .where(
      and(
        inWorkspace(pushSubscription.workspaceId, auth),
        eq(pushSubscription.userId, auth.userId),
        eq(pushSubscription.endpoint, endpoint),
      ),
    );
}

/** The push service said the subscription is gone. */
export async function deletePushSubscription(db: Db | Tx, auth: WorkspaceScope, endpoint: string): Promise<void> {
  await db
    .delete(pushSubscription)
    .where(and(inWorkspace(pushSubscription.workspaceId, auth), eq(pushSubscription.endpoint, endpoint)));
}

/** How many browsers of the caller are subscribed. */
export async function countPushSubscriptionsOfCaller(db: Db | Tx, auth: AuthContext): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(pushSubscription)
    .where(and(inWorkspace(pushSubscription.workspaceId, auth), eq(pushSubscription.userId, auth.userId)));
  return row?.count ?? 0;
}

/** The subscriptions of these people in the workspace, with whose each is. */
export async function findPushSubscriptions(
  db: Db | Tx,
  auth: WorkspaceScope,
  userIds: string[],
): Promise<Array<PushSubscriptionTarget & { userId: string }>> {
  if (userIds.length === 0) return [];
  return db
    .select({
      userId: pushSubscription.userId,
      endpoint: pushSubscription.endpoint,
      p256dh: pushSubscription.p256dh,
      auth: pushSubscription.auth,
    })
    .from(pushSubscription)
    .where(and(inWorkspace(pushSubscription.workspaceId, auth), inArray(pushSubscription.userId, userIds)));
}
