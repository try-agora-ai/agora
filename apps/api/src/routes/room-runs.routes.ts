import {
  ApprovalParam,
  DecideApprovalBody,
  DismissRunBody,
  fromPublicId,
  ReplyRunsQuery,
  type ReplyRunsResponse,
  type RetryRunResponse,
  RoomParam,
  RoomRunParam,
  type RunsNeedingAttentionResponse,
  StopRunBody,
  type StopRunResponse,
  toPublicId,
} from "@agora/contracts";
import {
  type Deps,
  decideApproval,
  dismissRun,
  listReplyRuns,
  listRunsNeedingAttention,
  type RunNeedingAttention,
  retryRun,
  stopRun,
} from "@agora/domain";
import { recordApprovalDecision, recordAttentionSent, recordRunStop } from "@agora/telemetry";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import {
  decideApprovalProblem,
  dismissRunProblem,
  NOT_FOUND,
  retryRunProblem,
  stopRunProblem,
} from "./rooms.problems.ts";

const toRunNeedingAttentionDto = (run: RunNeedingAttention): RunsNeedingAttentionResponse["runs"][number] => {
  const line = {
    runId: toPublicId("run", run.runId),
    agentId: toPublicId("agent", run.agentId),
    triggerSeq: run.triggerSeq,
    requestedBy: toPublicId("user", run.requestedBy),
    canDismiss: run.canDismiss,
    canRetry: run.canRetry,
    canSeeRun: run.canSeeRun,
    canEditAgent: run.canEditAgent,
  };
  switch (run.status) {
    case "limit_reached":
      return { ...line, status: run.status, reason: run.reason };
    case "failed":
      return { ...line, status: run.status, ...(run.cause !== undefined && { cause: run.cause }) };
    case "cancelled":
      return { ...line, status: run.status, reason: run.reason };
    default:
      throw new Error(`A run needing attention this code does not know: ${JSON.stringify(run satisfies never)}`);
  }
};

/**
 * The runs of a Room that stopped at a limit or failed (#20), or were cancelled with nothing written (#37): the ones
 * whose line the Room still shows, the dismissal of that line, and "Try again" (#233); #386, the decision on a run's
 * request for an approval; #387, stopping a run or removing it from the queue. Mounted only by `roomRoutes`, behind its
 * session and workspace check.
 */
export const roomRunRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    // #666: the run behind each agent's reply, for the header of the reply.
    .get("/:roomId/replies", validate("param", RoomParam), validate("query", ReplyRunsQuery), async (c) => {
      const result = await listReplyRuns({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        seqs: c.req.valid("query").seqs,
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: ReplyRunsResponse = {
        replies: result.value.map((reply) => ({ ...reply, runId: toPublicId("run", reply.runId) })),
      };
      return c.json(body, 200);
    })
    .get("/:roomId/runs/attention", validate("param", RoomParam), async (c) => {
      const result = await listRunsNeedingAttention({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: RunsNeedingAttentionResponse = { runs: result.value.map(toRunNeedingAttentionDto) };
      return c.json(body, 200);
    })
    .post(
      "/:roomId/runs/:runId/dismiss",
      validate("param", RoomRunParam),
      validate("json", DismissRunBody),
      async (c) => {
        const param = c.req.valid("param");
        const result = await dismissRun({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          roomId: fromPublicId("room", param.roomId) ?? "",
          runId: fromPublicId("run", param.runId) ?? "",
          eventId: c.req.valid("json").eventId,
        });
        if (!result.ok) return problem(c, dismissRunProblem(result.error));
        // The line is gone for everyone, whether this call dismissed it or an earlier one did.
        return c.body(null, 204);
      },
    )
    // #233: "Try again". No body: every click, by anyone, answers the run the first one launched, so the key of the
    // operation is the run it repeats, not an event id of the client's.
    .post("/:roomId/runs/:runId/retry", validate("param", RoomRunParam), async (c) => {
      const param = c.req.valid("param");
      const result = await retryRun({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", param.roomId) ?? "",
        runId: fromPublicId("run", param.runId) ?? "",
      });
      if (!result.ok) return problem(c, retryRunProblem(result.error));
      const body: RetryRunResponse = { runId: toPublicId("run", result.value.runId) };
      return c.json(body, result.value.retried ? 201 : 200);
    })
    // #387: "Stop" on a run working, waiting for another or for an approval, and "Remove from queue" on one queued.
    .post("/:roomId/runs/:runId/stop", validate("param", RoomRunParam), validate("json", StopRunBody), async (c) => {
      const param = c.req.valid("param");
      const result = await stopRun({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", param.roomId) ?? "",
        runId: fromPublicId("run", param.runId) ?? "",
        eventId: c.req.valid("json").eventId,
      });
      if (!result.ok) return problem(c, stopRunProblem(result.error));
      const { outcome, stoppedFrom } = result.value;
      if (stoppedFrom !== undefined) recordRunStop(stoppedFrom);
      const body: StopRunResponse = { outcome };
      // A removal is done; a stop is told to the run, which ends once an action under way ends.
      return outcome === "removed_from_queue" ? c.json(body, 200) : c.json(body, 202);
    })
    // #386: "Approve" or "Decline" on an agent's request for a write of a Tool.
    .post(
      "/:roomId/approvals/:approvalId/decision",
      validate("param", ApprovalParam),
      validate("json", DecideApprovalBody),
      async (c) => {
        const param = c.req.valid("param");
        const body = c.req.valid("json");
        const result = await decideApproval({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          roomId: fromPublicId("room", param.roomId) ?? "",
          approvalId: fromPublicId("approval", param.approvalId) ?? "",
          eventId: body.eventId,
          ...(body.decision === "approve"
            ? { decision: "approve" as const, alwaysAllow: body.alwaysAllow }
            : { decision: "decline" as const, reason: body.reason }),
        });
        if (!result.ok) return problem(c, decideApprovalProblem(result.error));
        if (result.value.decided) recordApprovalDecision(result.value);
        recordAttentionSent("approval", result.value.noticed);
        // Decided, by this call or by a resend of the same eventId.
        return c.body(null, 204);
      },
    );
