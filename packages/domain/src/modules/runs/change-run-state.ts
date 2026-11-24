import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { AgentRuntimeFailureReason } from "../../ports/agent-runtime.ts";
import { canStartWorking } from "../policy/index.ts";
import {
  announceAttention,
  announceRunEndTo,
  appendEvent,
  type RoomEvent,
  type RunCancellation,
  type RunFailure,
  type RunLimit,
  startAgentWriting,
  stopAgentWriting,
} from "../rooms/index.ts";
import type { RedoReason } from "./check-before-post.ts";
import { recordGateDecision } from "./gate-audit.ts";
import { queueNextPersonalRun } from "./next-personal-run.ts";
import { runMayAnswer } from "./run-access.ts";
import { stateEventId } from "./run-event-id.ts";
import { queueUnreadSteersIn } from "./run-steering.ts";
import {
  countWorkspaceWorkingRunsLocked,
  type DoneOutcome,
  findRun,
  isRunQueued,
  type RunRecord,
  transitionRun,
} from "./runs.repo.ts";

type ChangeRunStateError = { code: "run_not_found" } | { code: "run_not_in_state" } | { code: "workspace_at_limit" };

/** Where the run goes, and how it ended once it finished. */
type RunChange =
  /**
   * #1369 (ADR-0164): `workingLimit`, how many runs of the workspace may work at once; with one, a run past it stays
   * queued (`workspace_at_limit`) and nothing is written.
   */
  | { runId: string; status: "working"; workingLimit?: number | null | undefined }
  | { runId: string; status: "done"; outcome: Exclude<DoneOutcome, "posted"> }
  | { runId: string; status: "limit_reached"; outcome: RunLimit }
  /** #1157: `modelFailureReason`, why the model could not be reached before any answer of the provider. */
  | { runId: string; status: "failed"; outcome: RunFailure; modelFailureReason?: AgentRuntimeFailureReason | undefined }
  | { runId: string; status: "cancelled"; outcome: RunCancellation };

/**
 * The event of the run's new state. A run that stopped or failed says who asked for it (#20); one that stopped says
 * at which limit, and a failed one not why, which is the run's record's, its logs' and its spans' (ADR-0040), except
 * that Agora could not authenticate with the model's provider (#1157).
 */
function payloadOf(run: RunRecord, change: RunChange): Extract<RoomEvent, { type: "run.state_changed" }>["payload"] {
  const base = { runId: run.id, agentId: run.agentId, triggerSeq: run.triggerSeq };
  switch (change.status) {
    case "working":
    case "done":
      return { ...base, status: change.status };
    case "limit_reached":
      return { ...base, status: change.status, reason: change.outcome, requestedBy: run.requestedBy };
    case "failed":
      // #1157: every reason the runtime names is a failure before any answer of the provider, Agora's own auth.
      return {
        ...base,
        status: change.status,
        requestedBy: run.requestedBy,
        ...(change.modelFailureReason !== undefined && { cause: "provider_auth" as const }),
      };
    case "cancelled":
      return { ...base, status: change.status, reason: change.outcome, requestedBy: run.requestedBy };
    default:
      throw new Error(`A change of run state this code does not know: ${JSON.stringify(change satisfies never)}`);
  }
}

/**
 * The run starts working or finishes (#18, item 4): the row and `run.state_changed` change in one transaction, under
 * the Room's lock. Repeating a change that already happened (a retried activity) writes nothing and answers
 * `resent`; a change out of order (done before working) is refused. `outcome` says how the run ended (#19); a run
 * ends done, or limit_reached or failed, which post nothing (#20), or cancelled with nothing written (#37). A run
 * whose reply, whole or partial, was posted is moved by `postRunReply`, with its message, before it comes here.
 *
 * #308: `heldBy`, why the gate held the reply of a run that ends here: its `gate.held` is written with the change.
 */
export async function changeRunState(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: RunChange & { heldBy?: RedoReason | undefined },
): Promise<Result<{ resent: boolean }, ChangeRunStateError>> {
  const found = await findRun(deps.db, auth, input.runId);
  if (!found) return err({ code: "run_not_found" });
  const outcome = await appendEvent<ChangeRunStateError>(
    deps,
    auth,
    {
      roomId: found.roomId,
      eventId: stateEventId(found.id, input.status),
      type: "run.state_changed",
      author: { type: "system" },
      payload: payloadOf(found, input),
    },
    {
      // The system moves a run it already accepted, whoever is in the Room now (ADR-0030). Whether the reply still
      // enters the Room is decided when it is posted (#19).
      authorize: async () => ok(undefined),
      change: async (tx) => {
        // Read under the Room's lock, only a run that will work waits for a place: one no longer queued (removed by a
        // person or by its Room's archive while it waited) is refused by the transition below, and one that may no
        // longer answer (its agent left the Room, or who asked lost access) starts to end at once, before any call.
        if (
          input.status === "working" &&
          input.workingLimit != null &&
          (await isRunQueued(tx, auth, found.id)) &&
          (await runMayAnswer({ db: tx, logger: deps.logger }, auth, found)).ok
        ) {
          const working = await countWorkspaceWorkingRunsLocked(tx, auth);
          if (!canStartWorking({ working, limit: input.workingLimit })) return err({ code: "workspace_at_limit" });
        }
        const at = deps.clock.now();
        const moved = await transitionRun(
          tx,
          auth,
          input.status === "working"
            ? { runId: found.id, from: "queued", to: "working", at }
            : {
                runId: found.id,
                from: "working",
                to: input.status,
                at,
                outcome: input.outcome,
                modelFailureReason: input.status === "failed" ? input.modelFailureReason : undefined,
              },
        );
        if (!moved) return err({ code: "run_not_in_state" });
        // #308, ADR-0060: the gate held the run's reply; the decision commits with the run's end, once.
        if (input.heldBy !== undefined) {
          await recordGateDecision(tx, deps, auth, found, { type: "gate.held", redoCount: null, reason: input.heldBy });
        }
        return ok(undefined);
      },
      // ADR-0097: every end that comes here answers the waiting messages; a stopped run ends elsewhere, and does not.
      // ADR-0122: and the steers the run never read get a run of their own.
      after: async (tx) => {
        if (input.status === "working") return;
        await queueNextPersonalRun(tx, deps, auth, found);
        await queueUnreadSteersIn(tx, deps, auth, found);
      },
    },
  );
  if (!outcome.ok) {
    // The Room is never deleted (ADR-0024) and the run points at it, and the event id is the run's own: either
    // refusal is a broken invariant.
    if (outcome.error.code === "room_not_found" || outcome.error.code === "event_id_conflict") {
      throw new Error(`A run's state could not be written: ${outcome.error.code}`);
    }
    return err(outcome.error);
  }
  if (!outcome.value.resent) await announceAttention(deps, auth, found.roomId, "working");
  // #388 (P12): the line of a run that failed or stopped at a limit counts as a mention of who asked for it, once.
  if (!outcome.value.resent && (input.status === "failed" || input.status === "limit_reached")) {
    await announceRunEndTo(deps, auth, {
      roomId: found.roomId,
      seq: outcome.value.event.seq,
      userId: found.requestedBy,
    });
  }
  // ADR-0014: ids and state only. A finished status is the source of the counter of runs by final state and reason.
  if (!outcome.value.resent) {
    deps.logger.info("run state changed", {
      runId: toPublicId("run", found.id),
      roomId: toPublicId("room", found.roomId),
      agentId: toPublicId("agent", found.agentId),
      status: input.status,
      ...(input.status !== "working" && { outcome: input.outcome }),
      // #1157: a closed code of the runtime's, never the provider's words (ADR-0014).
      ...(input.status === "failed" &&
        input.modelFailureReason !== undefined && { modelFailureReason: input.modelFailureReason }),
      // #233: a run launched again by "Try again" says, in each of its lines, the run it repeats.
      ...(found.retryOf !== null && { retryOf: toPublicId("run", found.retryOf) }),
    });
  }
  if (!outcome.value.resent && input.heldBy !== undefined) {
    // #308, ADR-0014: ids and the reason, never the reply. The source of the gate's held decisions.
    deps.logger.info("reply held by the gate", {
      runId: toPublicId("run", found.id),
      roomId: toPublicId("room", found.roomId),
      agentId: toPublicId("agent", found.agentId),
      reason: input.heldBy,
    });
  }
  // #19, item 2: after the commit, and again on a repeated change, so a retried step puts back a signal it lost.
  const writing = { roomId: found.roomId, agentId: found.agentId, runId: found.id };
  if (input.status === "working") await startAgentWriting(deps, writing);
  else await stopAgentWriting(deps, writing);
  return ok({ resent: outcome.value.resent });
}
