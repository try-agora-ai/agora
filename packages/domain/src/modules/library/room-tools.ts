import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { canUseToolInRoom } from "../policy/index.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";
import {
  listToolOperationRecords,
  listToolRecords,
  markNeedsReconnecting,
  type ToolAccess,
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
  serverUrl: string;
  connectionId: string;
  credentialId: string;
  credentialGrant: number;
  audience: { collectionId: string; name: string } | null;
  operations: Array<{
    name: string;
    description: string | null;
    inputSchema: Record<string, unknown>;
    access: ToolAccess;
  }>;
};

/**
 * The Tools of the workspace a run of an agent version given `agentToolIds` may use in the Room, by `canUseToolInRoom`,
 * read inside `tx`: the caller's snapshot of the Room's permissions (G2). In the order the Tools were created.
 */
export async function listRoomTools(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentToolIds: string[],
): Promise<RoomTool[]> {
  if (agentToolIds.length === 0) return [];
  const linked = await listRoomCollectionRecords(tx, auth, roomId);
  const roomCollectionIds = linked.map((each) => each.collectionId);
  const applying = (await listToolRecords(tx, auth)).filter((record) =>
    canUseToolInRoom({
      tool: {
        status: "active",
        audienceCollectionId: record.audienceCollectionId,
        needsReconnecting: record.needsReconnectingGrant === record.credentialGrant,
      },
      agentHasTool: agentToolIds.includes(record.id),
      roomCollectionIds,
    }),
  );
  const operations = await listToolOperationRecords(
    tx,
    auth,
    applying.map((record) => record.id),
  );
  const names = new Map(linked.map((each) => [each.collectionId, each.name]));
  return applying.map((record) => toRoomTool(record, names, operations));
}

function toRoomTool(
  record: ToolRecord,
  collectionNames: Map<string, string>,
  operations: Awaited<ReturnType<typeof listToolOperationRecords>>,
): RoomTool {
  const { audienceCollectionId } = record;
  return {
    id: record.id,
    name: record.name,
    serverUrl: record.serverUrl,
    connectionId: record.connectionId,
    credentialId: record.credentialId,
    credentialGrant: record.credentialGrant,
    audience:
      audienceCollectionId === null
        ? null
        : { collectionId: audienceCollectionId, name: collectionNames.get(audienceCollectionId) ?? "" },
    operations: operations
      .filter((operation) => operation.toolId === record.id)
      .map(({ name, description, inputSchema, access }) => ({ name, description, inputSchema, access })),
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
  tool: { id: string; connectionId: string; credentialId: string },
  grant: number,
): Promise<void> {
  const marked = await markNeedsReconnecting(deps.db, auth, {
    connectionId: tool.connectionId,
    credentialId: tool.credentialId,
    grant,
    at: deps.clock.now(),
  });
  if (marked) deps.logger.warn("tool needs reconnecting", { toolId: toPublicId("tool", tool.id) });
}
