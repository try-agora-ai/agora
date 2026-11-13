import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import {
  announceAttention,
  appendEvent,
  clearConversationReplyBuffers,
  findEventByEventId,
  type StoppedAction,
  stopAgentWriting,
} from "../rooms/index.ts";
import type { ActDeps } from "./action-end.ts";
import { type ApprovalRecord, findRunApprovals, transitionApproval } from "./approvals.repo.ts";
import type { Ended } from "./end-run-without-reply.ts";
import { interruptAction } from "./interrupt-action.ts";
import { approvalCancelledEventId, approvalRequestEventId, stateEventId } from "./run-event-id.ts";
import { launchSteerFallbackRuns, queueUnreadSteersIn } from "./run-steering.ts";
import { findRun, type RunRecord, transitionRun } from "./runs.repo.ts";

/**
 * #387 (P10, E8 of epic #4): the run a person stopped ends, with nothing of its reply posted, not even what it had
 * written (unlike a cancellation by Temporal, ADR-0037). Its request that waited for a decision is no longer needed:
 * `pending → cancelled`, with `approval.cancelled` by the system, so deciding it later is `approval_not_pending`; one
 * approved and not begun is never begun (`interrupted`). Then `working | awaiting_approval → cancelled` with `stopped`
 * and its `run.state_changed` commit together, the event saying who stopped it and the actions it had executed, read
 * under the Room's lock: the run's workflow calls this only once an action it executed ended. Repeating it answers how
 * the run ended. Ends the agent's writing.
 */
export async function endStoppedRun(
  deps: ActDeps & Pick<Deps, "runLauncher">,
  auth: AuthContext,
  input: { runId: string },
): Promise<Result<Ended, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const { stoppedBy } = run;
  // Only a run someone stopped, as recorded under the Room's lock before the run was told, ends here.
  if (stoppedBy === null) throw new Error("A run ended stopped without who stopped it");
  for (const approval of await findRunApprovals(deps.db, auth, run.id)) {
    const status =
      approval.status === "pending" ? await cancelApproval(deps, auth, run, approval, stoppedBy) : approval.status;
    // Approved before the stop, its action not begun: it never will be.
    if (status === "approved") await interruptAction(deps, auth, { runId: run.id, approvalId: approval.id });
  }
  const actions: StoppedAction[] = [];
  const written = await appendEvent<{ code: "run_not_in_state" }>(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: stateEventId(run.id, "cancelled"),
      type: "run.state_changed",
      author: { type: "system" },
      payload: {
        runId: run.id,
        agentId: run.agentId,
        triggerSeq: run.triggerSeq,
        status: "cancelled",
        reason: "stopped",
        requestedBy: run.requestedBy,
        stoppedBy,
        // Filled in `change`, under the Room's lock, before the event is written.
        actions,
      },
    },
    {
      // The system ends a run a person stopped (ADR-0030).
      authorize: async () => ok(undefined),
      change: async (tx) => {
        const moved = await transitionRun(tx, auth, {
          runId: run.id,
          from: ["working", "awaiting_approval"],
          to: "cancelled",
          at: deps.clock.now(),
          outcome: "stopped",
        });
        if (!moved) return err({ code: "run_not_in_state" });
        actions.push(...(await executedActions(tx, auth, run)));
        // ADR-0122: unlike a personal conversation's waiting messages (ADR-0097), a steer the stopped run never read
        // still gets a run of its own: whoever wrote it did not ask for the stop.
        await queueUnreadSteersIn(tx, deps, auth, run);
        return ok(undefined);
      },
    },
  );
  await stopAgentWriting(deps, { roomId: run.roomId, agentId: run.agentId, runId: run.id });
  if (written.ok) {
    if (!written.value.resent) {
      await announceAttention(deps, auth, run.roomId, "working");
      // ADR-0014: ids, state and counts only, never what the actions did.
      deps.logger.info("run state changed", {
        runId: toPublicId("run", run.id),
        roomId: toPublicId("room", run.roomId),
        agentId: toPublicId("agent", run.agentId),
        status: "cancelled",
        outcome: "stopped",
        executedActions: actions.length,
        ...(run.retryOf !== null && { retryOf: toPublicId("run", run.retryOf) }),
      });
    }
    // ADR-0094: the Stop signal and the post gate both end here, after the transaction has committed.
    await clearConversationReplyBuffers(deps, auth, run.roomId, run.id);
    await launchSteerFallbackRuns(deps, auth, run.id);
    return ok({ outcome: "stopped", resent: written.value.resent });
  }
  // The Room is never deleted (ADR-0024), the run points at it, and the event id is the run's own.
  if (written.error.code !== "run_not_in_state") throw new Error(`A stopped run could not end: ${written.error.code}`);
  // It ended already, by an earlier call or another step: as it ended.
  const ended = await findRun(deps.db, auth, run.id);
  if (ended?.outcome === null || ended === undefined) throw new Error("A stopped run is neither working nor finished");
  await clearConversationReplyBuffers(deps, auth, run.roomId, run.id);
  return ok({ outcome: ended.outcome, resent: true });
}

/**
 * The pending request of the stopped run, cancelled with `approval.cancelled` by the system, once; a decision or an
 * expiry that came first stands. The state the approval is in after, as the database returned it.
 */
async function cancelApproval(
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  approval: ApprovalRecord,
  stoppedBy: string,
): Promise<ApprovalRecord["status"]> {
  let status = approval.status;
  const written = await appendEvent<{ code: "approval_not_pending" }>(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: approvalCancelledEventId(approval.id),
      type: "approval.cancelled",
      author: { type: "system" },
      payload: { approvalId: approval.id, runId: run.id, stoppedBy },
    },
    {
      // The system cancels what nobody needs any more (ADR-0030).
      authorize: async () => ok(undefined),
      change: async (tx) => {
        const cancelled = await transitionApproval(tx, auth, {
          approvalId: approval.id,
          from: "pending",
          to: "cancelled",
        });
        status = cancelled.approval.status;
        return cancelled.moved ? ok(undefined) : err({ code: "approval_not_pending" });
      },
    },
  );
  if (written.ok) {
    if (!written.value.resent) {
      // ADR-0070: cancellation changes the pending count for every active member, after the commit.
      await announceAttention(deps, auth, run.roomId);
      // ADR-0014: ids only.
      deps.logger.info("approval cancelled", {
        approvalId: toPublicId("approval", approval.id),
        runId: toPublicId("run", run.id),
        roomId: toPublicId("room", run.roomId),
      });
    }
    return "cancelled";
  }
  if (written.error.code !== "approval_not_pending") {
    throw new Error(`An approval could not be cancelled: ${written.error.code}`);
  }
  return status;
}

/** The actions the run executed, by their requests' names, in the order it asked for them; read in `tx`. */
async function executedActions(tx: Tx, auth: AuthContext, run: RunRecord): Promise<StoppedAction[]> {
  const executed = (await findRunApprovals(tx, auth, run.id)).filter((approval) => approval.status === "executed");
  const actions: StoppedAction[] = [];
  for (const approval of executed) {
    const requested = await findEventByEventId(tx, auth, run.roomId, approvalRequestEventId(run.id, approval.park));
    if (requested?.type !== "approval.requested") throw new Error("An executed approval has no request in its Room");
    const { toolName, operation } = requested.payload;
    actions.push({ approvalId: approval.id, toolName, operation });
  }
  return actions;
}
