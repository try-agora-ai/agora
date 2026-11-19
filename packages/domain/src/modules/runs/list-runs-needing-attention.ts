import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findCreator } from "../library/index.ts";
import { canDismissRun, canManageAgents, canRetryRun, canSeeRuns } from "../policy/index.ts";
import { type FailureCause, isRunLimit, type RoomNotFound, type RunLimit, requireRoomAccess } from "../rooms/index.ts";
import { findUndismissedRuns, hasRunInProgress } from "./runs.repo.ts";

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
  const [manager, agents] = await Promise.all([
    findCreator(deps.db, auth),
    findAgentSummaries(deps.db, auth, [...new Set(runs.map((run) => run.agentId))]),
  ]);
  const mayEdit = (agentId: string) => {
    const agent = agents.get(agentId);
    // An archived agent is not edited (#17); it is restored first.
    return manager !== undefined && agent !== undefined && !agent.archived && canManageAgents(manager, agent);
  };
  return ok(
    runs.map((run) => {
      const facts = { ...access.value, requestedBy: run.requestedBy };
      const stopped = run.status === "cancelled";
      const base = {
        runId: run.id,
        agentId: run.agentId,
        triggerSeq: run.triggerSeq,
        requestedBy: run.requestedBy,
        canDismiss: canDismissRun(auth, facts),
        // ADR-0040: a cancelled run was stopped by someone, and keeps only Dismiss; #648, no failure to see either.
        // #441: nor does an archived Room launch it again until it is restored (#439).
        canRetry: !stopped && !busy && !access.value.archived && canRetryRun(auth, facts),
        canSeeRun: !stopped && canSeeRuns(auth, access.value),
        canEditAgent: !stopped && mayEdit(run.agentId),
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
      throw new Error(`A run that needs attention is ${run.status} with ${run.outcome}`);
    }),
  );
}
