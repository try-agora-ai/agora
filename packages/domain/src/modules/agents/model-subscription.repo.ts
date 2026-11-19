import { and, eq, isNotNull, ne } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { modelSubscription } from "./agents.schema.ts";

// #1166: the only functions that read or write `model_subscription`. Every query is limited to the workspace.

export type SubscriptionRecord = {
  id: string;
  connectionId: string;
  status: "connecting" | "connected";
  authorizationId: string | null;
  credentialId: string | null;
  accountId: string | null;
  accountEmail: string | null;
  connectedAt: Date | null;
};

const columns = {
  id: modelSubscription.id,
  connectionId: modelSubscription.connectionId,
  status: modelSubscription.status,
  authorizationId: modelSubscription.authorizationId,
  credentialId: modelSubscription.credentialId,
  accountId: modelSubscription.accountId,
  accountEmail: modelSubscription.accountEmail,
  connectedAt: modelSubscription.connectedAt,
};

/** The workspace's subscription that is not ended; `lock` holds it until the transaction ends. */
export async function findLiveSubscription(
  db: Db | Tx,
  scope: WorkspaceScope,
  options: { lock?: boolean } = {},
): Promise<SubscriptionRecord | undefined> {
  const query = db
    .select(columns)
    .from(modelSubscription)
    .where(
      and(
        inWorkspace(modelSubscription.workspaceId, scope),
        eq(modelSubscription.provider, "openai-codex"),
        ne(modelSubscription.status, "ended"),
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for("update") : query);
  if (!row || row.status === "ended") return undefined;
  return { ...row, status: row.status };
}

export async function insertConnectingSubscription(
  tx: Tx,
  scope: WorkspaceScope,
  values: { id: string; connectionId: string; authorizationId: string; now: Date },
): Promise<void> {
  await tx.insert(modelSubscription).values({
    id: values.id,
    workspaceId: scope.workspaceId,
    provider: "openai-codex",
    connectionId: values.connectionId,
    status: "connecting",
    authorizationId: values.authorizationId,
    createdAt: values.now,
  });
}

/** Connects the attempt `id` while it is still the one waiting; `false` when it was ended or replaced since. */
export async function markSubscriptionConnected(
  db: Db | Tx,
  scope: WorkspaceScope,
  id: string,
  values: { credentialId: string; accountId: string; accountEmail: string | null; now: Date },
): Promise<boolean> {
  const rows = await db
    .update(modelSubscription)
    .set({
      status: "connected",
      credentialId: values.credentialId,
      accountId: values.accountId,
      accountEmail: values.accountEmail,
      connectedAt: values.now,
    })
    .where(
      and(
        inWorkspace(modelSubscription.workspaceId, scope),
        eq(modelSubscription.id, id),
        eq(modelSubscription.status, "connecting"),
      ),
    )
    .returning({ id: modelSubscription.id });
  return rows.length > 0;
}

/**
 * Ends the subscription (ADR-0024): refused or expired, replaced by a new attempt, or disconnected. `retire` names a
 * credential the vault keeps for it, which stays to retire until the vault does.
 */
export async function markSubscriptionEnded(
  db: Db | Tx,
  scope: WorkspaceScope,
  id: string,
  now: Date,
  options: { retire?: string | null; settle?: boolean } = {},
): Promise<void> {
  await db
    .update(modelSubscription)
    .set({
      status: "ended",
      endedAt: now,
      ...(options.retire && { retireCredentialId: options.retire }),
      ...(options.settle && { settleAuthorization: true }),
    })
    .where(and(inWorkspace(modelSubscription.workspaceId, scope), eq(modelSubscription.id, id)));
}

/** A credential the vault kept for the attempt `id`, which ended meanwhile: to retire. */
export async function markCredentialToRetire(
  db: Db | Tx,
  scope: WorkspaceScope,
  id: string,
  credentialId: string,
): Promise<void> {
  await db
    .update(modelSubscription)
    .set({ retireCredentialId: credentialId })
    .where(and(inWorkspace(modelSubscription.workspaceId, scope), eq(modelSubscription.id, id)));
}

/** The credentials of the workspace's ended attempts that the vault has not retired yet. */
export async function listCredentialsToRetire(
  db: Db | Tx,
  scope: WorkspaceScope,
): Promise<Array<{ id: string; credentialId: string }>> {
  const rows = await db
    .select({ id: modelSubscription.id, credentialId: modelSubscription.retireCredentialId })
    .from(modelSubscription)
    .where(and(inWorkspace(modelSubscription.workspaceId, scope), isNotNull(modelSubscription.retireCredentialId)));
  return rows.flatMap((row) => (row.credentialId === null ? [] : [{ id: row.id, credentialId: row.credentialId }]));
}

/** The vault retired the credential of the attempt `id`. */
export async function clearCredentialToRetire(db: Db | Tx, scope: WorkspaceScope, id: string): Promise<void> {
  await db
    .update(modelSubscription)
    .set({ retireCredentialId: null })
    .where(and(inWorkspace(modelSubscription.workspaceId, scope), eq(modelSubscription.id, id)));
}

/** The workspace's attempts ended while connecting, whose device code the vault is still to be asked about. */
export async function listAttemptsToSettle(
  db: Db | Tx,
  scope: WorkspaceScope,
): Promise<Array<{ id: string; authorizationId: string }>> {
  const rows = await db
    .select({ id: modelSubscription.id, authorizationId: modelSubscription.authorizationId })
    .from(modelSubscription)
    .where(and(inWorkspace(modelSubscription.workspaceId, scope), eq(modelSubscription.settleAuthorization, true)));
  return rows.flatMap((row) =>
    row.authorizationId === null ? [] : [{ id: row.id, authorizationId: row.authorizationId }],
  );
}

/** The vault answered about the attempt `id`: anything it kept is now marked to retire. */
export async function markAttemptSettled(
  db: Db | Tx,
  scope: WorkspaceScope,
  id: string,
  credentialId: string | null,
): Promise<void> {
  await db
    .update(modelSubscription)
    .set({ settleAuthorization: false, ...(credentialId !== null && { retireCredentialId: credentialId }) })
    .where(and(inWorkspace(modelSubscription.workspaceId, scope), eq(modelSubscription.id, id)));
}
