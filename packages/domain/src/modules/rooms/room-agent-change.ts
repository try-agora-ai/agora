import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Result } from "../../platform/result.ts";
import type { EventIdConflict } from "./append-event.ts";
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
  } else deps.logger.info("room agent change refused", { ...fields, reason: outcome.error.code });
}
