import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { insertToolOAuthState } from "./connections.repo.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import { logConnectionStep } from "./library-log.ts";
import { newOAuthState, OAUTH_STATE_TTL_MS, toolOAuthRedirectUri } from "./oauth-state.ts";
import { catalogClientFor, serverKey, TOOL_CATALOG } from "./tool-catalog.ts";
import { lockToolRecord } from "./tools.repo.ts";

type StartDeps = Pick<Deps, "db" | "clock" | "logger" | "webOrigin" | "connectionCredentials" | "toolCatalogClients">;

/** Why the vault gave no address to authorize at: the server's refusals, or the vault or the server not answering. */
type StartRefusal =
  | { code: "tool_server_refused" }
  | { code: "tool_issuer_refused" }
  | { code: "tool_oauth_unavailable" }
  | { code: "provider_unavailable" };

type Started = Result<{ authorizationUrl: string }, StartRefusal>;

/**
 * #642 (ADR-0077): an Owner starts connecting a Tool by the OAuth of its MCP server. The Tool asked for is kept with a
 * state of single use, for this person and workspace (ADR-0044), and is created at the return; its Connection's id is
 * chosen now, because the vault ties the pending authorization, its PKCE verifier included, to it. The vault is asked
 * after the transaction: no call to another service holds the workspace row.
 */
export async function startToolOAuth(
  deps: StartDeps,
  auth: AuthContext,
  input: {
    name: string;
    serverUrl: string;
    audienceCollectionId: string | null;
    /** #624 (ADR-0078): whose account agents act as, shared when not said; the Owner's connection keeps the client. */
    accountMode?: "shared" | "personal";
    /** #1401 (ADR-0166): the prefix of its actions the Owner asked for, kept until the return; suggested when absent. */
    prefix?: string;
  },
): Promise<
  Result<{ authorizationUrl: string }, { code: "forbidden" } | { code: "audience_not_found" } | StartRefusal>
> {
  const now = deps.clock.now();
  const { state, stateHash } = newOAuthState();
  const connectionId = uuidv7(now);
  const kept = await deps.db.transaction(async (tx) => {
    // The role as it is now, under the workspace row (ADR-0026): the session's may be from before a demotion.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "forbidden" as const });
    const audience = input.audienceCollectionId;
    if (audience !== null && !(await holdCollectionRecord(tx, auth, audience))) {
      return err({ code: "audience_not_found" as const });
    }
    await insertToolOAuthState(tx, auth, {
      id: uuidv7(now),
      stateHash,
      now,
      expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS),
      pendingTool: {
        connectionId,
        name: input.name,
        serverUrl: input.serverUrl,
        audienceCollectionId: audience,
        accountMode: input.accountMode ?? "shared",
        ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
      },
    });
    return ok(undefined);
  });
  logConnectionStep(deps, auth, "started", { provider: "mcp", outcome: kept.ok ? "ok" : kept.error.code });
  if (!kept.ok) return kept;
  return authorize(deps, auth, { connectionId, serverUrl: input.serverUrl, state });
}

/**
 * #642: an Owner starts reconnecting a Tool connected by OAuth, on the same Tool, as a source is reconnected (#255).
 * `tool_not_found` also for a person who is not an Owner, before the Tool is looked for, so they learn nothing of it.
 */
export async function startToolReconnection(
  deps: StartDeps,
  auth: AuthContext,
  input: { toolId: string },
): Promise<
  Result<
    { authorizationUrl: string },
    { code: "tool_not_found" } | { code: "tool_auth_method_mismatch" } | StartRefusal
  >
> {
  const now = deps.clock.now();
  const { state, stateHash } = newOAuthState();
  const kept = await deps.db.transaction(async (tx) => {
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" as const });
    const record = await lockToolRecord(tx, auth, input.toolId);
    if (!record) return err({ code: "tool_not_found" as const });
    // A Tool of API key takes a new key ("Update list"): its server may have no OAuth at all.
    if (record.authMethod !== "oauth") return err({ code: "tool_auth_method_mismatch" as const });
    await insertToolOAuthState(tx, auth, {
      id: uuidv7(now),
      stateHash,
      now,
      expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS),
      toolId: record.id,
    });
    return ok(record);
  });
  logConnectionStep(deps, auth, "reconnect started", {
    provider: "mcp",
    outcome: kept.ok ? "ok" : kept.error.code,
  });
  if (!kept.ok) return kept;
  const { connectionId, serverUrl } = kept.value;
  return authorize(deps, auth, { connectionId, serverUrl, state });
}

/**
 * The vault's address to authorize at, with the catalog's client when the server is in the catalog: always, at the
 * first connection and at every reconnection, or the vault would register a dynamic client in its place (#628).
 */
async function authorize(
  deps: StartDeps,
  auth: AuthContext,
  input: { connectionId: string; serverUrl: string; state: string },
): Promise<Started> {
  const client = catalogClientFor(deps.toolCatalogClients, input.serverUrl);
  const authorized = await deps.connectionCredentials.mcpAuthorizationUrl({
    workspaceId: auth.workspaceId,
    connectionId: input.connectionId,
    serverUrl: input.serverUrl,
    state: input.state,
    redirectUri: toolOAuthRedirectUri(deps.webOrigin),
    client,
  });
  // The state stays unused and expires; the Owner starts again.
  if (authorized.ok) return ok({ authorizationUrl: authorized.value });
  switch (authorized.error.code) {
    case "server_refused":
      return err({ code: "tool_server_refused" });
    case "registration_unavailable":
      return err({ code: "tool_oauth_unavailable" });
    case "issuer_refused": {
      // #623: the vault refused the catalog's client: a server naming another issuer, or a client the operator gave
      // wrong in TOOL_CATALOG_CLIENTS. The catalog's id tells which, never the address (ADR-0063).
      const entry = TOOL_CATALOG.find((each) => serverKey(each.serverUrl) === serverKey(input.serverUrl));
      deps.logger.warn("tool catalog client refused", {
        workspaceId: toPublicId("workspace", auth.workspaceId),
        catalogEntry: entry?.id ?? "unknown",
      });
      return err({ code: "tool_issuer_refused" });
    }
    case "provider_unavailable":
      return err({ code: "provider_unavailable" });
  }
}
