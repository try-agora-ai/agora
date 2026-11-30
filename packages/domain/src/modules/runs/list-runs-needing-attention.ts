import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findCreator } from "../library/index.ts";
import { canAgentAnswer, canDismissRun, canManageAgents, canRetryRun, canSeeRuns } from "../policy/index.ts";
import {
  type FailureCause,
  isRunLimit,
  listRoomAgentIds,
  type RoomNotFound,
  type RunLimit,
  requireRoomAccess,
} from "../rooms/index.ts";
import { findUndismissedRuns, hasRunInProgress, STOPPED_BY_PERSON } from "./runs.repo.ts";

/**
 * A run whose line the Room shows: it stopped at a limit or failed (#20), or was cancelled before writing anything
 * (#37), and nobody dismissed it nor tried it again (#233). Which limit it stopped at is said, for the Room's sentence
 * of it; why it failed is not the Room's (ADR-0040).
 */
export type RunNeedingAttention = {
  runId: string;
  agentId: string;
  triggerSeq: number;
  requestedBy: string;
  /** #632: whether the reader may dismiss the line and try the run again, so the web shows only what they may do. */
  canDismiss: boolean;
  canRetry: boolean;
  /**
   * #648: on a run that did not respond, whether the reader may open it in Runs, where why it failed is (ADR-0040),
   * and edit its agent, so the line links only where the reader may go.
   */
  canSeeRun: boolean;
  canEditAgent: boolean;
} & (
  | { status: "limit_reached"; reason: RunLimit }
  // #1157: `cause`, only when Agora could not authenticate with the model's provider; why else it failed is not said.
  | { status: "failed"; cause?: FailureCause }
  | { status: "cancelled"; reason: "nothing_posted" }
  // #1158: a run a person stopped, which only Try again concerns; its line is the stop's own ("Ana stopped Atlas.").
  | { status: "cancelled"; reason: "stopped" | "removed_from_queue" }
);

/**
 * The runs of the Room that stopped, failed or were cancelled with nothing written (#37), and whose line nobody
 * dismissed yet, for whoever reads the Room (#20):
 * the line stays until dismissed, also for who opens the Room after the run ended. The order they were asked in.
 */
export async function listRunsNeedingAttention(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string },
): Promise<Result<RunNeedingAttention[], RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const runs = await findUndismissedRuns(deps.db, auth, input.roomId);
  // ADR-0097: nothing is tried again beside the run at work in a personal conversation.
  const busy = access.value.kind === "personal" && (await hasRunInProgress(deps.db, auth, input.roomId));
  const [manager, agents, inRoom] = await Promise.all([
    findCreator(deps.db, auth),
    findAgentSummaries(deps.db, auth, [...new Set(runs.map((run) => run.agentId))]),
    listRoomAgentIds(deps.db, auth, input.roomId),
  ]);
  // #1158 (review): what `retryRun` checks of the agent, so the line never offers a Try again that answers 409: an
  // agent archived, or out of the Room, answers no one there (#16, #19, ADR-0086).
  const mayAnswer = (agentId: string) => {
    const agent = agents.get(agentId);
    return (
      agent !== undefined &&
      !agent.archived &&
      canAgentAnswer(auth, {
        kind: access.value.kind,
        origin: agent.origin,
        // ADR-0169: in a personal conversation, the agent it was opened with.
        inRoom:
          access.value.kind === "personal" ? access.value.conversationAgentId === agentId : inRoom.includes(agentId),
      })
    );
  };
  const mayEdit = (agentId: string) => {
    const agent = agents.get(agentId);
    // An archived agent is not edited (#17); it is restored first.
    return manager !== undefined && agent !== undefined && !agent.archived && canManageAgents(manager, agent);
  };
  return ok(
    runs.map((run) => {
      const facts = { ...access.value, requestedBy: run.requestedBy };
      const cancelled = run.status === "cancelled";
      // #1158 (ADR-0071, amended): a run a person stopped is tried again as one that failed, and has no line to dismiss.
      const byPerson = cancelled && STOPPED_BY_PERSON.some((outcome) => outcome === run.outcome);
      const base = {
        runId: run.id,
        agentId: run.agentId,
        triggerSeq: run.triggerSeq,
        requestedBy: run.requestedBy,
        canDismiss: !byPerson && canDismissRun(auth, facts),
        // ADR-0040: a run the Temporal cancelled keeps only Dismiss; #648, no failure to see in a cancelled one either.
        // #441: nor does an archived Room launch it again until it is restored (#439).
        canRetry:
          (!cancelled || byPerson) &&
          !busy &&
          !access.value.archived &&
          mayAnswer(run.agentId) &&
          canRetryRun(auth, facts),
        canSeeRun: !cancelled && canSeeRuns(auth, access.value),
        canEditAgent: !cancelled && mayEdit(run.agentId),
      };
      // The check constraints give a run stopped at a limit one of the limits.
      if (run.status === "limit_reached" && isRunLimit(run.outcome)) {
        return { ...base, status: run.status, reason: run.outcome };
      }
      if (run.status === "failed") {
        return { ...base, status: run.status, ...(run.providerAuthFailed && { cause: "provider_auth" as const }) };
      }
      if (run.status === "cancelled" && run.outcome === "nothing_posted") {
        return { ...base, status: run.status, reason: run.outcome };
      }
      if (run.status === "cancelled" && (run.outcome === "stopped" || run.outcome === "removed_from_queue")) {
        return { ...base, status: run.status, reason: run.outcome };
      }
      throw new Error(`A run that needs attention is ${run.status} with ${run.outcome}`);
    }),
  );
}
