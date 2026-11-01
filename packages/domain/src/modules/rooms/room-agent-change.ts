import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Result } from "../../platform/result.ts";
import type { EventIdConflict } from "./append-event.ts";
import type { NamedCollection } from "./entry-access.ts";
import type { AgentChangeType, RoomEvent } from "./room-event.ts";

/** Why adding or removing an agent of the Room was refused. Every one of them leaves the Room as it was. */
export type RoomAgentRefusal =
  | { code: "room_not_found" }
  | { code: "not_room_admin" }
  | { code: "agent_not_found" }
  | { code: "agent_archived" }
  | { code: "agent_already_in_room" }
  | { code: "agent_not_in_room" }
  // #439: an archived Room takes no agent.
  | { code: "room_archived" }
  // #754 (ADR-0082): the agent brings Collections these active members do not read; `collections`, those of them the
  // person adding the agent reads, by name; `hiddenCollectionCount`, how many others, never named to them.
  | {
      code: "members_without_access";
      userIds: string[];
      collections: NamedCollection[];
      hiddenCollectionCount: number;
    }
  | EventIdConflict;

export type RoomAgentResult<E extends RoomAgentRefusal> = Result<{ event: RoomEvent; resent: boolean }, E>;

/**
 * The structured log of each addition or removal of an agent and of each refusal (#17): Room, author, agent and the
 * reason, with ids only (ADR-0014).
 */
export function logRoomAgentChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  change: { roomId: string; agentId: string; type: AgentChangeType },
  outcome: RoomAgentResult<RoomAgentRefusal>,
): void {
  const fields = {
    roomId: toPublicId("room", change.roomId),
    actorId: toPublicId("user", auth.userId),
    agentId: toPublicId("agent", change.agentId),
    change: change.type,
  };
  if (outcome.ok) {
    if (!outcome.value.resent) deps.logger.info("room agent changed", { ...fields, seq: outcome.value.event.seq });
  } else {
    // #754: how many people lack access, and to how many Collections, never who nor which by name.
    const missing =
      outcome.error.code === "members_without_access"
        ? {
            missingCount: outcome.error.userIds.length,
            collectionCount: outcome.error.collections.length + outcome.error.hiddenCollectionCount,
          }
        : {};
    deps.logger.info("room agent change refused", { ...fields, reason: outcome.error.code, ...missing });
  }
}
