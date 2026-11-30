import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { ToolOperationsError } from "../../ports/tool-operations.ts";
import type { ToolServerOperation } from "../../ports/tool-server.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { insertToolAccountEntries, insertToolEntry } from "../rooms/index.ts";
import { giveNewToolToAgents } from "./agent-tool-access.ts";
import type { ProviderReturn } from "./complete-connection.ts";
import { consumeToolOAuthState } from "./connections.repo.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import type { PendingTool } from "./library.schema.ts";
import { logConnectionStep, logToolChange } from "./library-log.ts";
import { hashOAuthState, toolOAuthRedirectUri } from "./oauth-state.ts";
import { completeOwnToolAccount } from "./own-tool-accounts.ts";
import { markToolNeedsReconnecting } from "./room-tools.ts";
import { type ToolServerRefusal, toolServerRefusal } from "./tool-view.ts";
import {
  findToolRecord,
  insertTool,
  lockToolRecord,
  removeToolAccounts,
  setReconnectedToolCredential,
  syncToolOperations,
} from "./tools.repo.ts";

/** Why the return changed nothing; `ownAccount` when it was a person's own account (#624), known once the state is. */
export type CompleteToolOAuthError = (
  | {
      code:
        | "oauth_state_invalid"
        | "oauth_denied"
        | "oauth_code_refused"
        | "provider_unavailable"
        | "forbidden"
        | "tool_not_found"
        | "audience_not_found"
        | "tool_oauth_unavailable";
    }
  | ToolServerRefusal
) & { ownAccount?: true };

/** `ownAccount` for the return of a person's own account on a personal Tool (#624), which lands on their accounts. */
type Completed = Result<{ toolId: string; reconnected: boolean; ownAccount?: true }, CompleteToolOAuthError>;

type CompleteDeps = Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials" | "toolOperations">;

/**
 * #642 (ADR-0077): the return from a Tool's MCP authorization server. The state is taken first, as a source's (#247):
 * only by who started it, once and in time. Then, outside any transaction, the vault exchanges the code and keeps the
 * tokens, and the Run Worker lists the operations with them (D4: the API never reads a token). Only then the Tool is
 * created, or the reconnected one takes the new credential, in a transaction with the role read again: an Owner
 * demoted meanwhile gets nothing, and the credential the vault kept for nothing is retired.
 */
export async function completeToolOAuth(
  deps: CompleteDeps,
  auth: AuthContext,
  input: ProviderReturn,
): Promise<Completed> {
  const result = await complete(deps, auth, input);
  logConnectionStep(deps, auth, "returned", {
    provider: "mcp",
    outcome: result.ok ? (result.value.reconnected ? "reconnected" : "connected") : result.error.code,
  });
  return result;
}

async function complete(deps: CompleteDeps, auth: AuthContext, input: ProviderReturn): Promise<Completed> {
  const now = deps.clock.now();
  const taken = await deps.db.transaction(async (tx) => {
    // The workspace row first (ADR-0026), then the state; the role may have changed since the start.
    const role = await holdActiveRole(tx, auth, auth.userId);
    const state = await consumeToolOAuthState(tx, auth, hashOAuthState(input.state), now);
    // #624: whoever does not manage the Tools could only have come back from their own account: their accounts page
    // says why, where the Tools' would say Page not found.
    if (!state) {
      const ownAccount = !role || !canManageTools({ role }) ? ({ ownAccount: true } as const) : {};
      return err({ code: "oauth_state_invalid" as const, ...ownAccount });
    }
    // #624: a person's own account is theirs to connect, Owner or not; `completeOwnToolAccount` decides with the Tool.
    const own = "toolId" in state && state.ownAccount;
    if (!role || (!own && !canManageTools({ role }))) return err({ code: "forbidden" as const });
    return ok(state);
  });
  if (!taken.ok) return taken;
  const own = "toolId" in taken.value && taken.value.ownAccount ? ({ ownAccount: true } as const) : {};
  if (input.error !== undefined) return err({ code: "oauth_denied", ...own });
  if (input.code === undefined) return err({ code: "oauth_code_refused", ...own });
  const exchange = { state: input.state, code: input.code };
  if ("toolId" in taken.value && taken.value.ownAccount) {
    const completed = await completeOwnToolAccount(deps, auth, { toolId: taken.value.toolId, ...exchange });
    return completed.ok ? completed : err({ ...completed.error, ownAccount: true });
  }
  if ("toolId" in taken.value) return reconnect(deps, auth, { toolId: taken.value.toolId, ...exchange });
  return create(deps, auth, { pending: taken.value.pendingTool, ...exchange });
}

async function create(
  deps: CompleteDeps,
  auth: AuthContext,
  input: { pending: PendingTool; state: string; code: string },
): Promise<Completed> {
  const { pending } = input;
  const connected = await connect(deps, auth, { connectionId: pending.connectionId, ...input });
  if (!connected.ok) return connected;
  const credentialId = connected.value;
  const listed = await listOperations(deps, auth, { credentialId, serverUrl: pending.serverUrl });
  if (!listed.ok) {
    await retire(deps, auth, credentialId);
    return listed;
  }
  const now = deps.clock.now();
  const toolId = uuidv7(now);
  const created = await deps.db.transaction(async (tx) => {
    // ADR-0026: the workspace row first, then the Collection of the audience, held so it is not removed meanwhile.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "forbidden" as const });
    const audience = pending.audienceCollectionId;
    if (audience !== null && !(await holdCollectionRecord(tx, auth, audience))) {
      return err({ code: "audience_not_found" as const });
    }
    await insertTool(tx, auth, {
      id: toolId,
      connectionId: pending.connectionId,
      name: pending.name,
      serverUrl: pending.serverUrl,
      audienceCollectionId: audience,
      // An MCP server has no standard way to say who authorized (ADR-0077): the account is shown by the Tool's name.
      accountName: pending.name,
      credentialId,
      now,
      authMethod: "oauth",
      accountMode: pending.accountMode ?? "shared",
      ...(pending.prefix === undefined ? {} : { prefix: pending.prefix }),
    });
    const operations = await syncToolOperations(tx, auth, toolId, listed.value, now);
    await insertToolEntry(tx, auth, { id: uuidv7(now), type: "tool.created", toolId, createdAt: now });
    // ADR-0168: a new Tool is every active agent's, at "Read and write"; the Owner narrows it after.
    await giveNewToolToAgents(tx, auth, { toolId, now });
    return ok(operations);
  });
  if (!created.ok) {
    await retire(deps, auth, credentialId);
    return created;
  }
  logToolChange(deps, auth, "create", { toolId, operations: created.value });
  return ok({ toolId, reconnected: false });
}

/**
 * #642: the Tool takes a new credential from the vault, on the same Connection. The vault keeps one credential in use
 * per Connection, so the old one is retired first; a reconnection that fails after it leaves the Tool needing to be
 * reconnected, as it was or would soon be.
 */
async function reconnect(
  deps: CompleteDeps,
  auth: AuthContext,
  input: { toolId: string; state: string; code: string },
): Promise<Completed> {
  const record = await findToolRecord(deps.db, auth, input.toolId);
  if (!record) return err({ code: "tool_not_found" });
  const retired = await deps.connectionCredentials.retire({
    workspaceId: auth.workspaceId,
    credentialId: record.credentialId,
  });
  if (!retired.ok) return err({ code: "provider_unavailable" });
  const connected = await connect(deps, auth, { connectionId: record.connectionId, ...input });
  if (!connected.ok) {
    await markToolNeedsReconnecting(deps, auth, record, record.credentialGrant);
    return connected;
  }
  const credentialId = connected.value;
  const listed = await listOperations(deps, auth, { credentialId, serverUrl: record.serverUrl });
  const now = deps.clock.now();
  const recorded = await deps.db.transaction(async (tx) => {
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "forbidden" as const });
    const locked = await lockToolRecord(tx, auth, record.id);
    if (!locked) return err({ code: "tool_not_found" as const });
    await setReconnectedToolCredential(tx, auth, locked.connectionId, { credentialId, now });
    // #624: retiring the workspace's credential to reconnect took the personal accounts with it in the vault (ADR-0077);
    // each person connects theirs again. #685: a withdrawal in the audit for each person who lost one.
    const withdrawn = await removeToolAccounts(tx, auth, locked.id, now);
    await insertToolAccountEntries(
      tx,
      auth,
      withdrawn.map((subjectId) => ({
        id: uuidv7(now),
        type: "tool.account_withdrawn" as const,
        toolId: locked.id,
        subjectId,
        createdAt: now,
      })),
    );
    // The account works again even when the list could not be read now: the operations stay as they were.
    const operations = listed.ok ? await syncToolOperations(tx, auth, locked.id, listed.value, now) : undefined;
    await insertToolEntry(tx, auth, {
      id: uuidv7(now),
      type: "tool.token_replaced",
      toolId: locked.id,
      createdAt: now,
    });
    return ok(operations);
  });
  if (!recorded.ok) {
    await retire(deps, auth, credentialId);
    // The old credential was retired for a reconnection that did not happen.
    if (recorded.error.code === "forbidden")
      await markToolNeedsReconnecting(deps, auth, record, record.credentialGrant);
    return recorded;
  }
  logToolChange(deps, auth, "reconnect", {
    toolId: record.id,
    ...(recorded.value === undefined ? {} : { operations: recorded.value }),
  });
  return ok({ toolId: record.id, reconnected: true });
}

/** The vault exchanges the code of the authorization `state` started for the Connection, and keeps the tokens. */
async function connect(
  deps: CompleteDeps,
  auth: AuthContext,
  input: { connectionId: string; state: string; code: string },
): Promise<Result<string, { code: "oauth_code_refused" | "provider_unavailable" }>> {
  const connected = await deps.connectionCredentials.mcpConnect({
    workspaceId: auth.workspaceId,
    connectionId: input.connectionId,
    state: input.state,
    code: input.code,
    redirectUri: toolOAuthRedirectUri(deps.webOrigin),
  });
  if (connected.ok) return ok(connected.value.credentialId);
  return err({ code: connected.error.code === "code_refused" ? "oauth_code_refused" : "provider_unavailable" });
}

/** D4: the Run Worker lists the operations with the credential's token; the API gets the operations only. */
async function listOperations(
  deps: CompleteDeps,
  auth: AuthContext,
  input: { credentialId: string; serverUrl: string },
): Promise<Result<ToolServerOperation[], CompleteToolOAuthError>> {
  const listed = await deps.toolOperations.listWithCredential({ workspaceId: auth.workspaceId, ...input });
  return listed.ok ? listed : err(listRefusal(listed.error));
}

function listRefusal(error: ToolOperationsError): CompleteToolOAuthError {
  return error.code === "credential_unavailable" ? { code: "tool_oauth_unavailable" } : toolServerRefusal(error);
}

/** The vault kept tokens no Tool will read: retired, so none is left behind (ADR-0024). */
async function retire(deps: CompleteDeps, auth: AuthContext, credentialId: string): Promise<void> {
  const retired = await deps.connectionCredentials.retire({ workspaceId: auth.workspaceId, credentialId });
  if (!retired.ok) {
    deps.logger.warn("tool credential not retired", {
      workspaceId: toPublicId("workspace", auth.workspaceId),
      credentialId: toPublicId("credential", credentialId),
    });
  }
}
