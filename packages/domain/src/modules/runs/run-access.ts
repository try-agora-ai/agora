import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRole } from "../identity/index.ts";
import { mayTalkToAgent } from "../library/index.ts";
import { canRunAnswerFor } from "../policy/index.ts";
import { findMembership, findRoomWelcomeFacts, listRoomAgentIds, requireRoomAccess } from "../rooms/index.ts";
import { findRunWelcome, type RunRecord } from "./runs.repo.ts";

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
  // ADR-0086: queueRuns enforces the identity boundary; personal runs need only their owner's ongoing access. ADR-0169:
  // and, with a catalog agent, that the owner still talks to it: taken out of its audience, the run does not answer.
  const { conversationAgentId } = access.value;
  if (conversationAgentId !== undefined && !(await mayTalkToAgent(deps.db, auth, conversationAgentId)))
    return err({ code: "requester_lost_access" });
  if (access.value.kind !== "personal") {
    const agents = await listRoomAgentIds(deps.db, auth, run.roomId);
    if (!agents.includes(run.agentId)) return err({ code: "agent_not_in_room" });
  }
  return welcomeMayAnswer(deps, auth, run);
}

/**
 * #1411 (ADR-0171): a welcome also needs, before the model and at the post, what it was admitted on: the Room still
 * welcomes new members, the agent still leads it and is not archived, and the person greeted (who may not be who asked
 * for a "Try again") is still active in the workspace and in the Room. Any other run passes.
 */
async function welcomeMayAnswer(
  deps: { db: Db | Tx },
  auth: AuthContext,
  run: RunRecord,
): Promise<Result<void, RunAccessLost>> {
  const welcome = await findRunWelcome(deps.db, auth, run);
  if (welcome === undefined) return ok(undefined);
  const facts = await findRoomWelcomeFacts(deps.db, auth, run.roomId);
  const lead = (await findAgentSummaries(deps.db, auth, [run.agentId])).get(run.agentId);
  if (!facts?.welcomeNewMembers || facts.leadAgentId !== run.agentId || !lead || lead.archived)
    return err({ code: "agent_not_in_room" });
  if ((await findActiveRole(deps.db, auth, welcome.userId)) === null) return err({ code: "requester_lost_access" });
  if ((await findMembership(deps.db, auth, run.roomId, welcome.userId))?.status !== "active")
    return err({ code: "requester_lost_access" });
  return ok(undefined);
}
