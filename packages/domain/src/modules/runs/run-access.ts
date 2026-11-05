import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentRecord } from "../agents/index.ts";
import { canAgentAnswer, canRunAnswerFor } from "../policy/index.ts";
import { listRoomAgentIds, requireRoomAccess } from "../rooms/index.ts";
import type { RunRecord } from "./runs.repo.ts";

/** Why a run may no longer answer: whoever asked cannot read the Room, or the agent was taken out of it. */
export type RunAccessLost = { code: "requester_lost_access" } | { code: "agent_not_in_room" };

/**
 * Orchestrator's decision on #19: before the model is called and again when the reply is posted, the person who asked
 * must still read the Room and the agent must still be in it. Who cannot see a resource gets nothing of it (AGENTS.md).
 * An agent archived in the catalog stays in the Room, and its run under way ends normally (#16). #304 (#3, E6): who
 * was suspended meanwhile still has the run answered; who was removed does not.
 */
export async function runMayAnswer(
  deps: { db: Db | Tx; logger: Deps["logger"] },
  auth: AuthContext,
  run: RunRecord,
): Promise<Result<void, RunAccessLost>> {
  const access = await requireRoomAccess(deps, auth, run.roomId, canRunAnswerFor);
  if (!access.ok) return err({ code: "requester_lost_access" });
  const agents = await listRoomAgentIds(deps.db, auth, run.roomId);
  const agent = await findAgentRecord(deps.db, auth, run.agentId);
  if (
    !agent ||
    !canAgentAnswer(auth, {
      personal: access.value.personal,
      origin: agent.origin,
      inRoom: agents.includes(run.agentId),
    })
  )
    return err({ code: "agent_not_in_room" });
  return ok(undefined);
}
