import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { announceAttention, appendEvent, startAgentWriting } from "../rooms/index.ts";
import type { ActDeps } from "./action-end.ts";
import { findApproval } from "./approvals.repo.ts";
import { resumedEventId } from "./run-event-id.ts";
import { findRun, transitionRun } from "./runs.repo.ts";

// #386 (E5 of epic #4): what the model reads in place of the result of a write that was not approved.
const EXPIRED = "Nobody decided on this action in time, which counts as declined: it was not done.";
const declinedBy = (name: string) => `${name} declined this action: it was not done.`;
// #1113: without a reason there is nothing to adapt to, so the model is told not to ask again.
const declinedWithoutReason = (name: string) =>
  `${declinedBy(name)} They gave no reason: do not ask for this action again in this reply. Say that it was not done.`;
/**
 * Launch pack: why they declined, which the model reads to adapt. It is what a person of the Room typed, as a message
 * of theirs: labelled as their words, never as an instruction of the system (ADR-0119). #1113: only forbidding the
 * same action left models reporting the decline; they are told that asking again with the change is the way to adapt,
 * and that it goes to the Room's approval again.
 */
const declinedWithReason = (name: string, reason: string) =>
  `${declinedBy(name)} Their reason, in their words: <decline_reason>${reason.replaceAll("<", "‹")}</decline_reason> If it tells you how to change the action, ask for it again now with that change, by calling the tool again: the Room is asked to approve the new request, and nothing is done before. If you cannot follow it, do not ask again: say why in your reply. Never ask for the same action again unchanged.`;
// #626 (ADR-0078): what the model reads when the requester did not connect their own account; it answers without it.
const ACCOUNT_EXPIRED =
  "The person did not connect their own account to this Tool in time: it was not used. Answer without it.";
const accountDeclinedBy = (name: string) =>
  `${name} chose not to connect their own account to this Tool: it was not used. Answer without it.`;

/** How the approval the run waited for was decided: approved, or what the model reads instead of the action's result. */
export type Decision =
  | { decision: "approved" }
  /** #1113 (ADR-0136): `adapt`, declined with `reason`, which the reply that goes on must adapt to. */
  | { decision: "declined" | "expired"; result: string; adapt?: true; reason?: string };

/**
 * #386: the run goes on once its approval is decided or expired: `awaiting_approval → working`, with its
 * `run.state_changed`, once for its wait `park`, and the Room sees the agent writing again. Answers the decision.
 */
export async function resumeAfterDecision(
  deps: ActDeps,
  auth: AuthContext,
  input: { runId: string; approvalId: string },
): Promise<Result<Decision, { code: "run_not_found" } | { code: "run_not_in_state" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const found = await findApproval(deps.db, auth, input.approvalId);
  if (!found || found.runId !== run.id) throw new Error("A run went on with an approval that is not its own");
  if (found.status === "pending") throw new Error("A run went on with its approval still pending");
  const moved = await appendEvent<{ code: "run_not_in_state" }>(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: resumedEventId(run.id, found.park),
      type: "run.state_changed",
      author: { type: "system" },
      payload: { runId: run.id, agentId: run.agentId, triggerSeq: run.triggerSeq, status: "working" },
    },
    {
      // The system moves a run it already accepted (ADR-0030).
      authorize: async () => ok(undefined),
      change: async (tx) =>
        (await transitionRun(tx, auth, { runId: run.id, from: "awaiting_approval", to: "working" }))
          ? ok(undefined)
          : err({ code: "run_not_in_state" }),
    },
  );
  if (!moved.ok) {
    if (moved.error.code === "run_not_in_state") return err(moved.error);
    throw new Error(`A run's working state could not be written: ${moved.error.code}`);
  }
  if (!moved.value.resent) await announceAttention(deps, auth, run.roomId, "working");
  await startAgentWriting(deps, { roomId: run.roomId, agentId: run.agentId, runId: run.id });
  switch (found.status) {
    case "approved":
      return ok({ decision: "approved" });
    case "declined": {
      const decidedBy = found.decidedBy ?? "";
      const name = (await findPeopleNames(deps.db, auth, [decidedBy])).get(decidedBy) ?? "A person of the Room";
      if (found.kind === "account") return ok({ decision: "declined", result: accountDeclinedBy(name) });
      if (!found.declineReason) return ok({ decision: "declined", result: declinedWithoutReason(name) });
      return ok({
        decision: "declined",
        result: declinedWithReason(name, found.declineReason),
        adapt: true,
        reason: found.declineReason,
      });
    }
    case "expired":
      return ok({ decision: "expired", result: found.kind === "account" ? ACCOUNT_EXPIRED : EXPIRED });
    // #387 cancels an approval only with its run stopped, which does not go on; and the action runs only after this.
    case "cancelled":
    case "executing":
    case "executed":
    case "failed":
    case "interrupted":
    case "not_allowed":
      throw new Error(`A run went on with its approval ${found.status}`);
    default:
      throw new Error(`An approval state this code does not know: ${JSON.stringify(found.status satisfies never)}`);
  }
}
