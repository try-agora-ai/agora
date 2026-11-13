import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { PushSubscriptionTarget } from "../../ports/web-push.ts";
import {
  countPushSubscriptionsOfCaller,
  revokePushSubscriptionOfCaller,
  upsertPushSubscription,
} from "./notifications.repo.ts";

type PushDeps = Pick<Deps, "db" | "clock"> & { webPush?: Deps["webPush"] };

/**
 * ADR-0124: whether this server sends browser notifications, the key a browser subscribes with, and how many of the
 * person's browsers are subscribed. Without VAPID keys the server sends none, and the web offers nothing.
 */
export async function readPushSettings(
  deps: PushDeps,
  auth: AuthContext,
): Promise<{ available: false } | { available: true; publicKey: string; subscriptions: number }> {
  if (!deps.webPush) return { available: false };
  return {
    available: true,
    publicKey: deps.webPush.publicKey,
    subscriptions: await countPushSubscriptionsOfCaller(deps.db, auth),
  };
}

/** ADR-0124: the person's browser accepted notifications; it receives them from now on. */
export async function subscribeToPush(
  deps: PushDeps,
  auth: AuthContext,
  input: PushSubscriptionTarget,
): Promise<Result<void, { code: "push_unavailable" }>> {
  if (!deps.webPush) return err({ code: "push_unavailable" });
  const now = deps.clock.now();
  await upsertPushSubscription(deps.db, auth, { ...input, id: uuidv7(now), createdAt: now });
  return ok(undefined);
}

/** ADR-0124: the person turned notifications off in this browser. Forgetting one already gone is not an error. */
export async function unsubscribeFromPush(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  input: { endpoint: string },
): Promise<void> {
  await revokePushSubscriptionOfCaller(deps.db, auth, input.endpoint, deps.clock.now());
}
