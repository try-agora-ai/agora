import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findAgentRecord } from "../agents/index.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools, toolRefusalInRoom } from "../policy/index.ts";
import { listRoomAgentIds, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { listCollectionsReachedBy } from "./room-collections.repo.ts";
import { listToolOperationRecords, listToolRecords, listVersionToolIds } from "./tools.repo.ts";

/** A Tool of the Room's agents in Room settings (#422): who has it, its operations by access, and why the Room filters it. */
type SettingsTool = {
  id: string;
  name: string;
  agents: Array<{ agentId: string; name: string }>;
  read: number;
  needsApproval: number;
  /** `null` when a run may use it in the Room now; otherwise the reason, from the run's own rule (ADR-0064). */
  refusal: "needs_reconnecting" | "audience_not_in_room" | null;
};

/**
 * #422: the active Tools the current version of an active agent of the Room has, for whoever reads the Room (an active
 * member or an Owner, #21); anyone else gets `room_not_found`. Each is decided by `toolRefusalInRoom`, the rule of the
 * run, so linking a Collection or reconnecting an account changes the list with no change here. In the order the Tools
 * were created. `canManageTools` is whether the reader may manage them in Library → Tools.
 */
export async function listRoomSettingsTools(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<{ tools: SettingsTool[]; canManageTools: boolean }, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  const role = await findActiveRole(deps.db, auth, auth.userId);
  const canManage = role !== null && canManageTools({ role });

  // An archived agent stays in the Room but cannot be mentioned, so no run of it uses a Tool (#17).
  const found = await Promise.all(
    (await listRoomAgentIds(deps.db, auth, roomId)).map((id) => findAgentRecord(deps.db, auth, id)),
  );
  const agents = found.filter(
    (agent): agent is NonNullable<typeof agent> => agent !== undefined && agent.status === "active",
  );
  const byVersion = await listVersionToolIds(
    deps.db,
    auth,
    agents.map((agent) => agent.current.id),
  );
  // #755 (ADR-0082): a Tool for a Collection applies for an agent that reaches the Collection in the Room.
  const reach = await Promise.all(
    agents.map(async (agent) => ({
      agent,
      collectionIds: (await listCollectionsReachedBy(deps.db, auth, roomId, agent.id)).map((each) => each.collectionId),
    })),
  );
  const given = (await listToolRecords(deps.db, auth)).flatMap((record) => {
    const holding = reach.filter(({ agent }) => byVersion.get(agent.current.id)?.includes(record.id));
    if (holding.length === 0) return [];
    const holders = holding.map(({ agent }) => agent);
    const refusals = holding.map(({ collectionIds }) =>
      toolRefusalInRoom({
        tool: {
          status: "active",
          audienceCollectionId: record.audienceCollectionId,
          needsReconnecting: record.needsReconnectingGrant === record.credentialGrant,
        },
        agentHasTool: true,
        collectionIds,
      }),
    );
    // It applies in the Room when it applies for one of its agents; otherwise the reason is the same for all of them,
    // as only the audience differs among them.
    const refusal = refusals.includes(null) ? null : (refusals[0] ?? null);
    // Given and active by the reading above, and no person's account read (#625): only two reasons are left.
    // What Room settings shows: a usable Tool, or one the Room filters for its account or its audience. Given and active
    // by the reading above, of active agents, and with no person's account read (#625), no other reason is left.
    if (refusal !== null && refusal !== "needs_reconnecting" && refusal !== "audience_not_in_room") return [];
    return [{ record, holders, refusal }];
  });
  const operations = await listToolOperationRecords(
    deps.db,
    auth,
    given.map(({ record }) => record.id),
  );
  return ok({
    canManageTools: canManage,
    tools: given.map(({ record, holders, refusal }) => {
      const own = operations.filter((operation) => operation.toolId === record.id);
      return {
        id: record.id,
        name: record.name,
        agents: holders.map((agent) => ({ agentId: agent.id, name: agent.name })),
        read: own.filter((operation) => operation.access === "read").length,
        needsApproval: own.filter((operation) => operation.access === "write").length,
        refusal,
      };
    }),
  });
}
