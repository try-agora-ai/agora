import { toPublicId } from "@agora/contracts";
import { sql } from "drizzle-orm";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findWorkspaceFeatures } from "../identity/index.ts";
import { canManageModelSubscription } from "../policy/index.ts";
import {
  clearCredentialToRetire,
  findLiveSubscription,
  insertConnectingSubscription,
  listAttemptsToSettle,
  listCredentialsToRetire,
  markAttemptSettled,
  markCredentialToRetire,
  markSubscriptionConnected,
  markSubscriptionEnded,
  type SubscriptionRecord,
} from "./model-subscription.repo.ts";

// #1166 (ADR-0133): the workspace's ChatGPT subscription in Manage → Models. The vault runs the device code and keeps
// the credential; here is only which attempt is live and the account. Whoever may not manage it gets `not_found`: the
// section does not exist for them (404, as anything they may not see).

const PROVIDER = "openai-codex" as const;

export type ModelSubscriptionView =
  | { provider: typeof PROVIDER; state: "not_connected" | "connecting" }
  | {
      provider: typeof PROVIDER;
      state: "connected";
      account: { id: string; email: string | null };
      connectedAt: Date;
      valid: boolean;
    };

export type ModelSubscriptionDeviceCode = {
  verificationUri: string;
  userCode: string;
  intervalSeconds: number;
  expiresAt: Date;
};

export type ModelSubscriptionPoll =
  | { status: "pending" | "slow_down" | "denied" | "expired" }
  | { status: "connected"; subscription: ModelSubscriptionView };

type SubscriptionDeps = Pick<Deps, "db" | "clock" | "logger" | "connectionCredentials">;
type NotFound = { code: "not_found" };
type Unavailable = { code: "provider_unavailable" };

async function mayManage(deps: SubscriptionDeps, auth: AuthContext): Promise<boolean> {
  const facts = await findWorkspaceFeatures(deps, auth);
  return facts !== undefined && canManageModelSubscription(auth, facts);
}

/** Two attempts of the same workspace at once take turns, so at most one is live (the unique index guarantees it). */
async function lockSubscriptions(tx: Tx, auth: AuthContext): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`model_subscription:${auth.workspaceId}`}, 0))`);
}

function connectedView(record: SubscriptionRecord, valid: boolean): ModelSubscriptionView {
  return {
    provider: PROVIDER,
    state: "connected",
    account: { id: record.accountId ?? "", email: record.accountEmail },
    connectedAt: record.connectedAt ?? new Date(0),
    valid,
  };
}

const logFields = (auth: AuthContext) => ({
  workspaceId: toPublicId("workspace", auth.workspaceId),
  provider: PROVIDER,
});

export async function getModelSubscription(
  deps: SubscriptionDeps,
  auth: AuthContext,
): Promise<Result<ModelSubscriptionView, NotFound | Unavailable>> {
  if (!(await mayManage(deps, auth))) return err({ code: "not_found" });
  // What an earlier disconnection left with the vault is finished here, so reloading the page finishes it too.
  if (!(await settleEnded(deps, auth))) return err({ code: "provider_unavailable" });
  const live = await findLiveSubscription(deps.db, auth);
  if (!live) return ok({ provider: PROVIDER, state: "not_connected" });
  if (live.status === "connecting" || live.credentialId === null)
    return ok({ provider: PROVIDER, state: "connecting" });
  const status = await deps.connectionCredentials.credentialStatus({
    workspaceId: auth.workspaceId,
    credentialId: live.credentialId,
  });
  // The vault down tells nothing of the credential, so the screen says so instead of guessing; one the vault no longer
  // has is not valid.
  if (!status.ok && status.error.code === "vault_unavailable") return err({ code: "provider_unavailable" });
  return ok(connectedView(live, status.ok && status.value === "active"));
}

/** Starts a device code. An attempt still waiting is replaced; a connected subscription is disconnected first. */
export async function connectModelSubscription(
  deps: SubscriptionDeps,
  auth: AuthContext,
): Promise<Result<ModelSubscriptionDeviceCode, NotFound | Unavailable | { code: "subscription_already_connected" }>> {
  if (!(await mayManage(deps, auth))) return err({ code: "not_found" });
  const live = await findLiveSubscription(deps.db, auth);
  if (live?.status === "connected") return err({ code: "subscription_already_connected" });
  const now = deps.clock.now();
  const connectionId = uuidv7(now);
  const started = await deps.connectionCredentials.startDeviceAuthorization({
    workspaceId: auth.workspaceId,
    connectionId,
  });
  if (!started.ok) return err({ code: "provider_unavailable" });
  const replaced = await deps.db.transaction(async (tx) => {
    await lockSubscriptions(tx, auth);
    const current = await findLiveSubscription(tx, auth, { lock: true });
    if (current?.status === "connected") return false;
    if (current) await markSubscriptionEnded(tx, auth, current.id, now, { settle: true });
    await insertConnectingSubscription(tx, auth, {
      id: uuidv7(now),
      connectionId,
      authorizationId: started.value.authorizationId,
      now,
    });
    return true;
  });
  if (!replaced) return err({ code: "subscription_already_connected" });
  deps.logger.info("model subscription connecting", logFields(auth));
  // A replaced attempt is settled now when the vault answers; otherwise the next reading does it.
  await settleEnded(deps, auth);
  const { verificationUri, userCode, intervalSeconds, expiresAt } = started.value;
  return ok({ verificationUri, userCode, intervalSeconds, expiresAt });
}

/** Asks the vault once about the waiting device code; the screen calls it at the interval. */
export async function pollModelSubscription(
  deps: SubscriptionDeps,
  auth: AuthContext,
): Promise<Result<ModelSubscriptionPoll, NotFound | Unavailable | { code: "subscription_not_connecting" }>> {
  if (!(await mayManage(deps, auth))) return err({ code: "not_found" });
  const live = await findLiveSubscription(deps.db, auth);
  if (live?.status !== "connecting" || live.authorizationId === null) {
    return err({ code: "subscription_not_connecting" });
  }
  const polled = await deps.connectionCredentials.pollDeviceAuthorization({
    workspaceId: auth.workspaceId,
    authorizationId: live.authorizationId,
  });
  if (!polled.ok && polled.error.code === "provider_unavailable") return err({ code: "provider_unavailable" });
  const answer = polled.ok ? polled.value : ({ status: "expired" } as const);
  const now = deps.clock.now();
  switch (answer.status) {
    case "pending":
    case "slow_down":
      return ok({ status: answer.status });
    case "denied":
    case "expired": {
      const ended = await deps.db.transaction(async (tx) => {
        await lockSubscriptions(tx, auth);
        const current = await findLiveSubscription(tx, auth, { lock: true });
        if (current?.id !== live.id || current.status !== "connecting") return false;
        await markSubscriptionEnded(tx, auth, live.id, now);
        return true;
      });
      if (!ended) return err({ code: "subscription_not_connecting" });
      deps.logger.info("model subscription ended", { ...logFields(auth), outcome: answer.status });
      return ok({ status: answer.status });
    }
    case "connected": {
      const values = {
        credentialId: answer.credentialId,
        accountId: answer.account.id,
        accountEmail: answer.account.email,
        now,
      };
      // Under the lock disconnecting and connecting again take: an attempt ended or replaced while the vault finished
      // the sign-in gets no credential, and the one the vault kept for it is retired. Another page's poll of the same
      // attempt that connected it first, with the same credential, is the same connection.
      const outcome = await deps.db.transaction(async (tx) => {
        await lockSubscriptions(tx, auth);
        const current = await findLiveSubscription(tx, auth, { lock: true });
        if (current?.id === live.id && current.status === "connected" && current.credentialId === answer.credentialId) {
          return { kept: true as const, record: current, first: false };
        }
        if (await markSubscriptionConnected(tx, auth, live.id, values)) {
          const record = { ...live, ...values, status: "connected" as const, connectedAt: now };
          return { kept: true as const, record, first: true };
        }
        await markCredentialToRetire(tx, auth, live.id, answer.credentialId);
        return { kept: false as const };
      });
      if (!outcome.kept) {
        await retireCredentials(deps, auth);
        return err({ code: "subscription_not_connecting" });
      }
      if (outcome.first) deps.logger.info("model subscription connected", logFields(auth));
      return ok({ status: "connected", subscription: connectedView(outcome.record, true) });
    }
  }
}

/**
 * Finishes with the vault what the workspace's ended attempts left: an attempt ended while connecting is asked about
 * once more (the vault answers a completed one again without asking the provider), and every credential kept for an
 * ended attempt is retired. `false` when the vault did not answer for one, which stays for the next try.
 */
async function settleEnded(deps: SubscriptionDeps, auth: AuthContext): Promise<boolean> {
  let all = true;
  for (const attempt of await listAttemptsToSettle(deps.db, auth)) {
    const polled = await deps.connectionCredentials.pollDeviceAuthorization({
      workspaceId: auth.workspaceId,
      authorizationId: attempt.authorizationId,
    });
    if (!polled.ok && polled.error.code === "provider_unavailable") {
      all = false;
      continue;
    }
    // Still pending at the vault: the person may yet approve it there, so it is asked again next time (the vault asks
    // the provider no faster than its interval, and the device code ends within minutes).
    if (polled.ok && (polled.value.status === "pending" || polled.value.status === "slow_down")) continue;
    const kept = polled.ok && polled.value.status === "connected" ? polled.value.credentialId : null;
    await markAttemptSettled(deps.db, auth, attempt.id, kept);
  }
  return (await retireCredentials(deps, auth)) && all;
}

/**
 * Retires in the vault every credential the workspace's ended attempts still hold; `false` when the vault did not
 * answer for one, which stays to retire at the next disconnection.
 */
async function retireCredentials(deps: SubscriptionDeps, auth: AuthContext): Promise<boolean> {
  let all = true;
  for (const pending of await listCredentialsToRetire(deps.db, auth)) {
    const retired = await deps.connectionCredentials.retire({
      workspaceId: auth.workspaceId,
      credentialId: pending.credentialId,
    });
    if (retired.ok) {
      await clearCredentialToRetire(deps.db, auth, pending.id);
    } else {
      all = false;
      deps.logger.warn("model subscription credential not retired", {
        ...logFields(auth),
        credentialId: toPublicId("credential", pending.credentialId),
      });
    }
  }
  return all;
}

/**
 * Ends the subscription and retires its credential in the vault, with any an earlier attempt left; with none, nothing
 * changes. `provider_unavailable` when the vault did not retire one: the subscription is ended, and disconnecting again
 * retires what is left.
 */
export async function disconnectModelSubscription(
  deps: SubscriptionDeps,
  auth: AuthContext,
): Promise<Result<null, NotFound | Unavailable>> {
  if (!(await mayManage(deps, auth))) return err({ code: "not_found" });
  const ended = await deps.db.transaction(async (tx) => {
    // The lock the completion of a sign-in takes: an attempt that connected meanwhile is ended with its credential.
    await lockSubscriptions(tx, auth);
    const current = await findLiveSubscription(tx, auth, { lock: true });
    if (!current) return false;
    await markSubscriptionEnded(tx, auth, current.id, deps.clock.now(), {
      retire: current.credentialId,
      settle: current.status === "connecting",
    });
    return true;
  });
  if (ended) deps.logger.info("model subscription disconnected", logFields(auth));
  if (!(await settleEnded(deps, auth))) return err({ code: "provider_unavailable" });
  return ok(null);
}
