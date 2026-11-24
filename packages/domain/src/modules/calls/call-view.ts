import type { CallPlatform } from "@agora/contracts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { MeetingGatewayState } from "../../ports/meeting-gateway.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRole } from "../identity/index.ts";
import { type CallAgentState, type CallRecord, listCallAgents } from "./calls.repo.ts";

/** #1043: a call as the Room shows it: each agent with how it is in the call and what the gate left of it. */
export type CallView = {
  callId: string;
  roomId: string;
  state: "active" | "ended";
  startedAt: Date;
  /** #1244: where the call happens. The meeting's link is not here: it stays in the call's table (ADR-0143). */
  platform: CallPlatform;
  /** #1244 (ADR-0143): where the meeting gateway is in the external meeting, as it answered; null when it did not. */
  meetingState: MeetingGatewayState | null;
  /**
   * #1294: the people (userIds) in a call inside the Room now, as its media server lists them; read by whoever needs it
   * (`getActiveCall`), empty otherwise.
   */
  people: string[];
  agents: Array<{
    agentId: string;
    name: string;
    state: CallAgentState;
    silencedUntil: Date | null;
    handRaised: boolean;
  }>;
};

export async function readCallView(db: Db | Tx, auth: AuthContext, found: CallRecord, now: Date): Promise<CallView> {
  const agents = await listCallAgents(db, auth, found.id);
  const names = await findAgentSummaries(
    db,
    auth,
    agents.map((one) => one.agentId),
  );
  return {
    callId: found.id,
    roomId: found.roomId,
    state: found.state,
    startedAt: found.createdAt,
    platform: found.platform,
    // Asked of the gateway by whoever needs it (`getActiveCall`), not on every reading of the call.
    meetingState: null,
    people: [],
    agents: agents.map((one) => ({
      agentId: one.agentId,
      name: names.get(one.agentId)?.name ?? "Agent",
      state: one.state,
      silencedUntil:
        one.gate.silencedUntil !== null && one.gate.silencedUntil > now.getTime()
          ? new Date(one.gate.silencedUntil)
          : null,
      handRaised: one.gate.handRaised,
    })),
  };
}

/**
 * #1043: the person who started the call, as the requester of what the system does for it (its runs, its lines), with
 * their role in the workspace now; null once they left the workspace, and the call does nothing more for them.
 */
export async function starterOf(db: Db | Tx, scope: WorkspaceScope, found: CallRecord): Promise<AuthContext | null> {
  const role = await findActiveRole(db, { ...scope, userId: found.startedBy, role: "member" }, found.startedBy);
  return role === null ? null : { workspaceId: scope.workspaceId, userId: found.startedBy, role };
}
