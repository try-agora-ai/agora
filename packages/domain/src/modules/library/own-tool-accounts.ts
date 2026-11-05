import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canConnectOwnToolAccount } from "../policy/index.ts";
import { insertToolAccountEntries } from "../rooms/index.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { insertToolOAuthState } from "./connections.repo.ts";
import { findCollectionNames, holdCollectionRecord } from "./library.repo.ts";
import { newOAuthState, OAUTH_STATE_TTL_MS, toolOAuthRedirectUri } from "./oauth-state.ts";
import {
  findToolRecord,
  listOwnToolAccounts,
  listToolRecords,
  lockToolRecord,
  removeOwnToolAccount,
  replaceOwnToolAccount,
  type ToolRecord,
} from "./tools.repo.ts";

// #624 (ADR-0078): a member's own account on a personal Tool. Each function acts on the caller's account only: none
// takes another person, and nothing here tells whose accounts there are (the Owner sees only how many, `toolViews`).

type OwnDeps = Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials">;

/** A personal Tool as its member sees it: where it applies, and when they connected their own account, if they did. */
export type OwnToolAccountView = {
  toolId: string;
  name: string;
  serverUrl: string;
  audience: { collectionId: string; name: string } | null;
  connectedAt: Date | null;
  /** #625: a run's server refused their account; they connect it again. */
  needsReconnecting: boolean;
};

/** Whether the caller is in the Tool's audience: the whole workspace, or a Collection they see. */
async function inAudience(db: Db | Tx, auth: AuthContext, record: ToolRecord): Promise<boolean> {
  if (record.audienceCollectionId === null) return true;
  return (await findVisibleCollection(db, auth, record.audienceCollectionId)) !== undefined;
}

async function mayConnect(db: Db | Tx, auth: AuthContext, role: WorkspaceRole | null, record: ToolRecord) {
  return canConnectOwnToolAccount(
    { role },
    { status: "active", accountMode: record.accountMode, inAudience: await inAudience(db, auth, record) },
  );
}

/**
 * The personal Tools the caller may connect their own account to, and those they still have an account on (which they
 * may always disconnect), the oldest first.
 */
export async function listOwnToolAccountViews(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<OwnToolAccountView[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role) return err({ code: "forbidden" });
  const accounts = new Map((await listOwnToolAccounts(deps.db, auth)).map((each) => [each.toolId, each]));
  const shown: ToolRecord[] = [];
  for (const record of await listToolRecords(deps.db, auth)) {
    if (accounts.has(record.id) || (await mayConnect(deps.db, auth, role, record))) shown.push(record);
  }
  const audiences = shown.flatMap((each) => (each.audienceCollectionId === null ? [] : [each.audienceCollectionId]));
  const names = await findCollectionNames(deps.db, auth, audiences);
  return ok(
    shown.map((record) => ({
      toolId: record.id,
      name: record.name,
      serverUrl: record.serverUrl,
      audience:
        record.audienceCollectionId === null
          ? null
          : { collectionId: record.audienceCollectionId, name: names.get(record.audienceCollectionId) ?? "" },
      connectedAt: accounts.get(record.id)?.connectedAt ?? null,
      needsReconnecting: (accounts.get(record.id)?.needsReconnectingSince ?? null) !== null,
    })),
  );
}

/**
 * The caller starts connecting their own account on a personal Tool: a state of single use for them and the Tool,
 * and the vault's address, with the client of the Tool's workspace connection and a new PKCE verifier (D3).
 * `tool_not_found` for a Tool they may not connect to, so they learn nothing of it.
 */
export async function startOwnToolAccount(
  deps: OwnDeps,
  auth: AuthContext,
  input: { toolId: string },
): Promise<Result<{ authorizationUrl: string }, { code: "tool_not_found" | "provider_unavailable" }>> {
  const record = await findToolRecord(deps.db, auth, input.toolId);
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!record || !(await mayConnect(deps.db, auth, role, record))) return err({ code: "tool_not_found" });
  const now = deps.clock.now();
  const { state, stateHash } = newOAuthState();
  const kept = await deps.db.transaction(async (tx) => {
    // ADR-0026: the role as it is now, under the workspace row.
    if (!(await holdActiveRole(tx, auth, auth.userId))) return false;
    await insertToolOAuthState(tx, auth, {
      id: uuidv7(now),
      stateHash,
      now,
      expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS),
      toolId: record.id,
      ownAccount: true,
    });
    return true;
  });
  if (!kept) return err({ code: "tool_not_found" });
  const authorized = await deps.connectionCredentials.mcpPersonalAuthorizationUrl({
    workspaceId: auth.workspaceId,
    connectionId: record.connectionId,
    userId: auth.userId,
    state,
    redirectUri: toolOAuthRedirectUri(deps.webOrigin),
  });
  if (authorized.ok) return ok({ authorizationUrl: authorized.value });
  // Without the workspace's connection there is nothing to connect to: as a Tool that does not exist.
  return err({ code: authorized.error.code === "not_connected" ? "tool_not_found" : "provider_unavailable" });
}

type OwnCompleted = Result<
  { toolId: string; reconnected: boolean; ownAccount: true },
  { code: "tool_not_found" | "oauth_code_refused" | "provider_unavailable" }
>;

/**
 * The return of the caller's own authorization, once its state was taken: the vault exchanges the code and keeps the
 * tokens as the caller's credential, which replaces the account they had (the vault keeps one per person). Then the
 * account is recorded under the role read again; a person who lost the Tool meanwhile keeps nothing.
 */
export async function completeOwnToolAccount(
  deps: OwnDeps,
  auth: AuthContext,
  input: { toolId: string; state: string; code: string },
): Promise<OwnCompleted> {
  const record = await findToolRecord(deps.db, auth, input.toolId);
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!record || !(await mayConnect(deps.db, auth, role, record))) return err({ code: "tool_not_found" });
  const before = (await listOwnToolAccounts(deps.db, auth)).find((each) => each.toolId === record.id);
  if (before) {
    const retired = await retireOwn(deps, auth, before.credentialId);
    if (!retired) return err({ code: "provider_unavailable" });
  }
  const connected = await deps.connectionCredentials.mcpConnect({
    workspaceId: auth.workspaceId,
    connectionId: record.connectionId,
    state: input.state,
    code: input.code,
    redirectUri: toolOAuthRedirectUri(deps.webOrigin),
    userId: auth.userId,
  });
  if (!connected.ok) {
    // The account before was retired for this one, which did not come: the person is shown disconnected, and no run
    // reads a credential the vault no longer has.
    if (before) await deps.db.transaction((tx) => removeOwn(tx, auth, record.id, deps.clock.now()));
    return err({ code: connected.error.code === "code_refused" ? "oauth_code_refused" : "provider_unavailable" });
  }
  const { credentialId } = connected.value;
  const now = deps.clock.now();
  const recorded = await deps.db.transaction(async (tx) => {
    const currentRole = await holdActiveRole(tx, auth, auth.userId);
    const locked = await lockToolRecord(tx, auth, record.id);
    // ADR-0054: a revoke takes the Collection for update; hold it before reading access until the account commits.
    if (
      !locked ||
      (locked.audienceCollectionId !== null && !(await holdCollectionRecord(tx, auth, locked.audienceCollectionId))) ||
      !(await mayConnect(tx, auth, currentRole, locked))
    ) {
      return false;
    }
    await replaceOwnToolAccount(tx, auth, { id: uuidv7(now), toolId: locked.id, credentialId, now });
    // #685 (ADR-0078): who connected their account, on which Tool and when; never the account at the server.
    await insertToolAccountEntries(tx, auth, [
      { id: uuidv7(now), type: "tool.account_connected", toolId: locked.id, subjectId: null, createdAt: now },
    ]);
    return true;
  });
  if (!recorded) {
    await retireOwn(deps, auth, credentialId);
    return err({ code: "tool_not_found" });
  }
  logOwnAccount(deps, auth, "tool account connected", record.id);
  return ok({ toolId: record.id, reconnected: before !== undefined, ownAccount: true });
}

/** The caller disconnects their own account on the Tool: the vault retires it and wipes its tokens, then the record. */
export async function disconnectOwnToolAccount(
  deps: OwnDeps,
  auth: AuthContext,
  input: { toolId: string },
): Promise<Result<void, { code: "tool_not_found" | "provider_unavailable" }>> {
  if (!(await findActiveRole(deps.db, auth, auth.userId))) return err({ code: "tool_not_found" });
  const account = (await listOwnToolAccounts(deps.db, auth)).find((each) => each.toolId === input.toolId);
  if (!account) return err({ code: "tool_not_found" });
  if (!(await retireOwn(deps, auth, account.credentialId))) return err({ code: "provider_unavailable" });
  await deps.db.transaction((tx) => removeOwn(tx, auth, input.toolId, deps.clock.now()));
  logOwnAccount(deps, auth, "tool account disconnected", input.toolId);
  return ok(undefined);
}

/**
 * Marks the caller's account on the Tool removed and, #685, audits it as their disconnection, in the same transaction;
 * nothing when there was no account.
 */
async function removeOwn(tx: Tx, auth: AuthContext, toolId: string, now: Date): Promise<void> {
  if (!(await removeOwnToolAccount(tx, auth, toolId, now))) return;
  await insertToolAccountEntries(tx, auth, [
    { id: uuidv7(now), type: "tool.account_disconnected", toolId, subjectId: null, createdAt: now },
  ]);
}

/** Retires the caller's own credential in the vault; whether the vault answered. */
async function retireOwn(deps: OwnDeps, auth: AuthContext, credentialId: string): Promise<boolean> {
  const retired = await deps.connectionCredentials.retire({
    workspaceId: auth.workspaceId,
    credentialId,
    userId: auth.userId,
  });
  if (!retired.ok) {
    deps.logger.warn("tool account credential not retired", {
      workspaceId: toPublicId("workspace", auth.workspaceId),
      credentialId: toPublicId("credential", credentialId),
    });
  }
  return retired.ok;
}

/** One line per account connected or disconnected: ids only, never the account at the server (ADR-0078). */
function logOwnAccount(deps: OwnDeps, auth: AuthContext, message: string, toolId: string): void {
  deps.logger.info(message, {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    toolId: toPublicId("tool", toolId),
  });
}
