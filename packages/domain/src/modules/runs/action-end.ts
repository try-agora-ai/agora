import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { ok } from "../../platform/result.ts";
import { type ActionStatus, appendEvent } from "../rooms/index.ts";
import { type ApprovalRecord, type ApprovalStatus, findApproval } from "./approvals.repo.ts";
import { actionFinishedEventId } from "./run-event-id.ts";
import type { RunRecord } from "./runs.repo.ts";

// #386 (E5 of epic #4, ADR-0069): how an approved action ends, shared by its execution and its interruption. The texts
// are what the model reads as the result of the write it paused on: fixed, nothing of the Room nor of the arguments.

export const INTERRUPTED =
  "This action was interrupted while it ran: it may or may not have been done, and it will not be tried again.";
/** The action ended before this answer could carry what the Tool said (a worker that died after it). */
const ENDED_EARLIER = (status: ActionStatus) => `This action already ended (${status}); its result is not available.`;

export type ActDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;

/** What the approved action did, and what the model reads of it. */
/**
 * #1402: `outcome`, how the call of the Tool ended when the server refused it in a way the run tells apart (403, 429,
 * an operation it no longer has); the Run Worker puts it on its span as `agora.tool.outcome`.
 */
export type ActionResult = {
  status: ActionStatus;
  result: string;
  outcome?: "forbidden" | "rate_limited" | "operation_missing";
};

/** The run's own approval, which it acts on. */
export async function requireApproval(
  db: Deps["db"] | Tx,
  auth: AuthContext,
  approvalId: string,
): Promise<ApprovalRecord> {
  const found = await findApproval(db, auth, approvalId);
  if (!found) throw new Error("An approval a run acts on was not found");
  return found;
}

/**
 * What a caller that did not end the action answers: how the record says it ended, which `action.finished` tells the
 * Room once, or that it is still being called, by an execution that is gone or still under way.
 */
export async function recorded(
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  approvalId: string,
  status: ApprovalStatus,
): Promise<ActionResult> {
  switch (status) {
    case "executing":
      return { status: "interrupted", result: INTERRUPTED };
    case "executed":
    case "failed":
    case "interrupted":
    case "not_allowed":
      return finished(deps, auth, run, approvalId, status, ENDED_EARLIER(status));
    case "pending":
    case "approved":
    case "declined":
    case "expired":
    case "cancelled":
      throw new Error(`An action ran with its approval ${status}`);
    default:
      throw new Error(`An approval state this code does not know: ${JSON.stringify(status satisfies never)}`);
  }
}

/**
 * `action.finished`, by the system, once whoever repeats it, after the transition that ended the action: a worker
 * that died between the two leaves it to the interruption, which writes it with the state recorded. #493: an
 * interruption says whether the Tool was called first, when its writer knows (`toolCalled`).
 */
export async function finished(
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  approvalId: string,
  status: ActionStatus,
  result: string,
  toolCalled?: boolean,
): Promise<ActionResult> {
  const written = await appendEvent(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: actionFinishedEventId(approvalId),
      type: "action.finished",
      author: { type: "system" },
      payload: { approvalId, runId: run.id, status, toolCalled },
    },
    // The system records a change already made (ADR-0030).
    { authorize: async () => ok(undefined) },
  );
  if (!written.ok) throw new Error(`An action's end could not be written: ${written.error.code}`);
  return { status, result };
}
