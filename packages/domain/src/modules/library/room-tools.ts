import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { canOfferToolOperation, type ToolAccessLevel, toolRefusalInRoom } from "../policy/index.ts";
import { findRoomAgentStatus } from "../rooms/index.ts";
import { type AgentToolAccessRecord, listAgentToolAccess } from "./agent-tool-access.repo.ts";
import { operationSchemaProblem } from "./operation-schema.ts";
import { listCollectionsReachedBy } from "./room-collections.repo.ts";
import {
  listOwnToolAccounts,
  listToolOperationRecords,
  listToolRecords,
  markNeedsReconnecting,
  markOwnToolAccountNeedsReconnecting,
  type ToolAccess,
  type ToolAccountMode,
  type ToolAccountRecord,
  type ToolRecord,
} from "./tools.repo.ts";

/**
 * #384: a Tool a run may use in a Room now (ADR-0064), with what its calls need: the server, the credential and the
 * grant it holds, its audience by name for the label of its results (G2), and its active operations as the Owner
 * classified them.
 */
export type RoomTool = {
  id: string;
  name: string;
  /** #1401 (ADR-0166): the stable start of the names of the Tool's actions, `<prefix>__<operation>`. */
  prefix: string;
  /** #1401: the shared account, as its Connection names it; on a personal Tool, the Owner's, never the requester's. */
  accountName: string;
  accountMode: ToolAccountMode;
  serverUrl: string;
  connectionId: string;
  credentialId: string;
  credentialGrant: number;
  /**
   * #625 (ADR-0078): on a personal Tool, the person whose own account the run uses, who asked for it: the credential is
   * theirs, read from the vault as theirs, and a refusal marks only their account. `null` on a shared Tool.
   */
  accountOwner: string | null;
  /**
   * #626 (ADR-0078): a personal Tool whose requester has no account on it, or one the server refused: it is offered,
   * and a call asks them to connect it, pausing the run; nothing reaches the server until they do.
   */
  accountMissing: boolean;
  audience: { collectionId: string; name: string } | null;
  /** ADR-0168: the run's agent's level on the Tool: `ask` for a Tool only its version chose, as before ADR-0168. */
  level: ToolAccessLevel;
  /** ADR-0168: the Owner who set the level, in whose name a write runs without approval; null at the default `ask`. */
  levelGrantedBy: string | null;
  operations: Array<{
    name: string;
    description: string | null;
    inputSchema: Record<string, unknown>;
    access: Exclude<ToolAccess, "off">;
  }>;
};

/**
 * The Tools of the workspace a run of an agent version given `agentToolIds` may use in the Room, by `canUseToolInRoom`,
 * read inside `tx`: the caller's snapshot of the Room's permissions (G2). In the order the Tools were created. #755:
 * a Tool for a Collection applies only when the run's agent, `agentId`, reaches that Collection in the Room.
 */
export async function listRoomTools(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
  agentToolIds: string[],
): Promise<RoomTool[]> {
  if (agentToolIds.length === 0) return [];
  const linked = await listCollectionsReachedBy(tx, auth, roomId, agentId);
  // #757: a suspended agent uses no Tool in the Room.
  const agentActive = (await findRoomAgentStatus(tx, auth, roomId, agentId)) === "active";
  const collectionIds = linked.map((each) => each.collectionId);
  // #625: the run acts for who asked for it, `auth.userId`: on a personal Tool, their own account or nothing.
  const accounts = new Map((await listOwnToolAccounts(tx, auth)).map((each) => [each.toolId, each]));
  const refusals = new Map<string, ReturnType<typeof toolRefusalInRoom>>();
  const applying = (await listToolRecords(tx, auth)).filter((record) => {
    const refusal = toolRefusalInRoom({
      tool: {
        status: "active",
        audienceCollectionId: record.audienceCollectionId,
        needsReconnecting: record.needsReconnectingGrant === record.credentialGrant,
        accountMode: record.accountMode,
      },
      agentHasTool: agentToolIds.includes(record.id),
      agentActive,
      collectionIds,
      requesterAccount: requesterAccount(accounts.get(record.id)),
    });
    refusals.set(record.id, refusal);
    // #626: a personal Tool without the requester's account stays, for a call to ask them for it.
    return refusal === null || refusal === "no_own_account";
  });
  const operations = await listToolOperationRecords(
    tx,
    auth,
    applying.map((record) => record.id),
  );
  const levels = new Map((await listAgentToolAccess(tx, auth, { agentId })).map((each) => [each.toolId, each]));
  const names = new Map(linked.map((each) => [each.collectionId, each.name]));
  return applying.map((record) => {
    const shared = toRoomTool(record, names, operations, levels.get(record.id));
    const account = accounts.get(record.id);
    if (refusals.get(record.id) === "no_own_account") {
      return { ...shared, credentialId: "", accountOwner: auth.userId, accountMissing: true };
    }
    if (record.accountMode !== "personal" || !account) return shared;
    // The person's credential starts at the grant 1, which the vault's renewal keeps.
    return { ...shared, credentialId: account.credentialId, credentialGrant: 1, accountOwner: auth.userId };
  });
}

function requesterAccount(account: ToolAccountRecord | undefined): "connected" | "needs_reconnecting" | "missing" {
  if (!account) return "missing";
  return account.needsReconnectingSince === null ? "connected" : "needs_reconnecting";
}

function toRoomTool(
  record: ToolRecord,
  collectionNames: Map<string, string>,
  operations: Awaited<ReturnType<typeof listToolOperationRecords>>,
  granted: AgentToolAccessRecord | undefined,
): RoomTool {
  const { audienceCollectionId } = record;
  const level = granted?.level ?? "ask";
  return {
    id: record.id,
    name: record.name,
    prefix: record.prefix,
    accountName: record.accountName,
    accountMode: record.accountMode,
    serverUrl: record.serverUrl,
    connectionId: record.connectionId,
    credentialId: record.credentialId,
    credentialGrant: record.credentialGrant,
    accountOwner: null,
    accountMissing: false,
    audience:
      audienceCollectionId === null
        ? null
        : { collectionId: audienceCollectionId, name: collectionNames.get(audienceCollectionId) ?? "" },
    level,
    levelGrantedBy: granted?.grantedBy ?? null,
    // ADR-0119: an operation the Owner turned off is never offered to a run, nor callable by one. #1402: nor one whose
    // schema the run cannot offer, which the Tool's page shows with why. ADR-0168: nor a write at "Read only".
    operations: operations.flatMap(({ toolId, name, description, inputSchema, access }) =>
      toolId === record.id &&
      access !== "off" &&
      canOfferToolOperation(level, access) &&
      operationSchemaProblem(inputSchema) === null
        ? [{ name, description, inputSchema, access }]
        : [],
    ),
  };
}

/**
 * #384 (E3): the Tool's server refused the token of `grant` during a run: its Connection "Needs reconnecting" until the
 * Owner gives a new one, and the Tool applies in no Room meanwhile. `grant` is the one the vault read the token with,
 * not the Room's: a token replaced between the two reads is the one refused. Logged with ids only (ADR-0014).
 */
export async function markToolNeedsReconnecting(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  tool: { id: string; connectionId: string; credentialId: string; accountOwner?: string | null },
  grant: number,
): Promise<void> {
  // #625 (ADR-0078): a person's own account refused needs reconnecting by them alone; the Tool stays for the others.
  if (tool.accountOwner) {
    const own = await markOwnToolAccountNeedsReconnecting(deps.db, auth, {
      toolId: tool.id,
      credentialId: tool.credentialId,
      at: deps.clock.now(),
    });
    if (own) deps.logger.warn("tool account needs reconnecting", { toolId: toPublicId("tool", tool.id) });
    return;
  }
  const marked = await markNeedsReconnecting(deps.db, auth, {
    connectionId: tool.connectionId,
    credentialId: tool.credentialId,
    grant,
    at: deps.clock.now(),
  });
  if (marked) deps.logger.warn("tool needs reconnecting", { toolId: toPublicId("tool", tool.id) });
}
