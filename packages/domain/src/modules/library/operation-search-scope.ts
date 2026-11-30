import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import {
  canRunAnswerFor,
  canSuggestToolInRoom,
  type UnavailableOperationReason,
  unavailableOperationReason,
} from "../policy/index.ts";
import { findPermissionsVersion, findRoomAgentStatus, listActiveMemberIds, requireRoomAccess } from "../rooms/index.ts";
import { findCreator } from "./creators.ts";
import { listCollectionsReachedBy } from "./room-collections.repo.ts";
import { listRoomTools, type RoomTool } from "./room-tools.ts";
import { listToolOperationRecords, listToolRecords } from "./tools.repo.ts";

/** #1404: an operation of a Tool of the agent version that the run cannot call in the Room now, and why. */
type UnavailableRoomOperation = {
  toolName: string;
  prefix: string;
  operation: string;
  reason: UnavailableOperationReason;
};

/**
 * #1404 (ADR-0167): what the search of operations reads, in one snapshot with the version of the Room's permissions
 * (G2): the Tools the run may use in the Room (`listRoomTools`, the same as each call reads); the operations of the
 * agent version's Tools that exist but are not available there (`unavailableOperationReason`); and the Tools of the
 * workspace the agent was not given that the search may name (`canSuggestToolInRoom`), by name only. `undefined` when
 * who asked no longer reaches the Room, as `readRoomSearchScope`.
 */
export type OperationSearchScope = {
  permissionsVersion: number;
  tools: RoomTool[];
  unavailable: UnavailableRoomOperation[];
  suggested: Array<{ id: string; name: string; prefix: string }>;
};

export async function readOperationSearchScope(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; agentId: string; agentToolIds: string[]; byRoutine: boolean },
): Promise<OperationSearchScope | undefined> {
  const { roomId, agentId, agentToolIds } = input;
  return deps.db.transaction(
    async (tx) => {
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, roomId, canRunAnswerFor);
      if (!access.ok) return undefined;
      const permissionsVersion = await findPermissionsVersion(tx, auth, roomId);
      if (permissionsVersion === undefined) return undefined;
      return {
        permissionsVersion,
        tools: await listRoomTools(tx, auth, roomId, agentId, agentToolIds),
        unavailable: await listUnavailableOperations(tx, auth, input),
        suggested: await listSuggestedTools(tx, auth, input),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function listUnavailableOperations(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; agentId: string; agentToolIds: string[] },
): Promise<UnavailableRoomOperation[]> {
  if (input.agentToolIds.length === 0) return [];
  const collectionIds = (await listCollectionsReachedBy(tx, auth, input.roomId, input.agentId)).map(
    (each) => each.collectionId,
  );
  const agentActive = (await findRoomAgentStatus(tx, auth, input.roomId, input.agentId)) === "active";
  const records = (await listToolRecords(tx, auth)).filter((record) => input.agentToolIds.includes(record.id));
  const operations = await listToolOperationRecords(
    tx,
    auth,
    records.map((record) => record.id),
  );
  return records.flatMap((record) =>
    operations.flatMap((operation) => {
      if (operation.toolId !== record.id) return [];
      const reason = unavailableOperationReason({
        tool: {
          status: "active",
          audienceCollectionId: record.audienceCollectionId,
          needsReconnecting: record.needsReconnectingGrant === record.credentialGrant,
          accountMode: record.accountMode,
        },
        agentHasTool: true,
        agentActive,
        collectionIds,
        operationOff: operation.access === "off",
      });
      return reason === null
        ? []
        : [{ toolName: record.name, prefix: record.prefix, operation: operation.name, reason }];
    }),
  );
}

/**
 * The Tools of the workspace the agent was not given that `canSuggestToolInRoom` lets the run name, read in `tx`: what
 * the search names and, #1405, the only Tools the run may ask the Owners for.
 */
export async function listSuggestedTools(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; agentToolIds: string[]; byRoutine: boolean },
): Promise<Array<{ id: string; name: string; prefix: string }>> {
  if (input.byRoutine) return [];
  const records = (await listToolRecords(tx, auth)).filter((record) => !input.agentToolIds.includes(record.id));
  if (records.length === 0) return [];
  const requester = await findCreator(tx, auth);
  // The facts of each person of the Room as the choice of an agent's Tools reads them; `findCreator` reads the role and
  // the permissions from the database, by `userId` in the workspace, never from the session.
  // One after the other: a transaction is one connection.
  const roomPeople: Array<Awaited<ReturnType<typeof findCreator>>> = [];
  for (const userId of await listActiveMemberIds(tx, auth, input.roomId)) {
    roomPeople.push(await findCreator(tx, { ...auth, userId }));
  }
  return records.flatMap((record) =>
    canSuggestToolInRoom({
      tool: { status: "active", audienceCollectionId: record.audienceCollectionId },
      agentHasTool: false,
      requester,
      roomPeople,
      byRoutine: false,
    })
      ? [{ id: record.id, name: record.name, prefix: record.prefix }]
      : [],
  );
}
