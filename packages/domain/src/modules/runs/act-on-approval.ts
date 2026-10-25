import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { agentTools, listRoomTools, markToolNeedsReconnecting, type RoomTool } from "../library/index.ts";
import {
  type ActionStatus,
  appendEvent,
  findEventByEventId,
  findPermissionsVersion,
  lockRoom,
  startAgentWriting,
} from "../rooms/index.ts";
import { hashOfArgs } from "./approval-args.ts";
import { type ApprovalRecord, findApproval, markApprovalExpired, moveAction } from "./approvals.repo.ts";
import { labelled } from "./operation-tools.ts";
import { runMayAnswer } from "./run-access.ts";
import {
  actionFinishedEventId,
  approvalExpiredEventId,
  approvalRequestEventId,
  resumedEventId,
} from "./run-event-id.ts";
import { findRun, type RunRecord, transitionRun } from "./runs.repo.ts";
import type { ToolGatewayDeps } from "./tool-gateway.ts";

// #386 (E5 of epic #4, ADR-0066): what the run does once its approval is decided or expires. The texts are what the
// model reads as the result of the write it paused on: fixed, nothing of the Room nor of the arguments.

/** E2: how long a write may take. */
const WRITE_TIMEOUT_MS = 60_000;

const EXPIRED = "Nobody decided on this action in time, which counts as declined: it was not done.";
const NOT_ALLOWED = "This action is no longer allowed in this Room: it was not done.";
const INTERRUPTED =
  "This action was interrupted while it ran: it may or may not have been done, and it will not be tried again.";
const UNKNOWN =
  "The Tool did not answer in time: whether the action was done is not known, and it will not be tried again.";
const VAULT_UNAVAILABLE = "The Tool's account could not be read: the action was not done.";
const TOKEN_REFUSED = "The Tool's account needs reconnecting by an Owner of the workspace: the action was not done.";
const declinedBy = (name: string) => `${name} declined this action: it was not done.`;
/** The action ended before this answer could carry what the Tool said (a worker that died after it). */
const ENDED_EARLIER = (status: ActionStatus) => `This action already ended (${status}); its result is not available.`;

type ActDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;

/**
 * #386 (P9): nobody decided the approval in its time: `approval.expired`, by the system, and the transition
 * `pending → expired` commit together under the Room's lock. A decision that came first stands, and nothing is written.
 */
export async function expireApproval(
  deps: ActDeps,
  auth: AuthContext,
  input: { approvalId: string },
): Promise<{ expired: boolean; waitedMs: number }> {
  const found = await findApproval(deps.db, auth, input.approvalId);
  if (!found) throw new Error("An approval a run waits for was not found");
  const written = await appendEvent<{ code: "approval_not_pending" }>(
    deps,
    auth,
    {
      roomId: found.roomId,
      eventId: approvalExpiredEventId(found.id),
      type: "approval.expired",
      author: { type: "system" },
      payload: { approvalId: found.id, runId: found.runId },
    },
    {
      // The system expires what nobody decided in time (ADR-0030).
      authorize: async () => ok(undefined),
      change: async (tx) =>
        (await markApprovalExpired(tx, auth, found.id)) ? ok(undefined) : err({ code: "approval_not_pending" }),
    },
  );
  const waitedMs = Math.max(deps.clock.now().getTime() - found.createdAt.getTime(), 0);
  const expired = written.ok && !written.value.resent;
  if (expired) {
    // ADR-0014: ids only.
    deps.logger.info("approval decided", {
      approvalId: toPublicId("approval", found.id),
      runId: toPublicId("run", found.runId),
      roomId: toPublicId("room", found.roomId),
      decision: "expired",
      waitedMs,
    });
  }
  return { expired, waitedMs };
}

/** How the approval the run waited for was decided: approved, or what the model reads instead of the action's result. */
export type Decision = { decision: "approved" } | { decision: "declined" | "expired"; result: string };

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
  await startAgentWriting(deps, { roomId: run.roomId, agentId: run.agentId, runId: run.id });
  switch (found.status) {
    case "approved":
      return ok({ decision: "approved" });
    case "declined": {
      const decidedBy = found.decidedBy ?? "";
      const name = (await findPeopleNames(deps.db, auth, [decidedBy])).get(decidedBy) ?? "A person of the Room";
      return ok({ decision: "declined", result: declinedBy(name) });
    }
    case "expired":
      return ok({ decision: "expired", result: EXPIRED });
    // #387 cancels an approval only with its run stopped, which does not go on.
    case "cancelled":
      throw new Error("A run went on with its approval cancelled");
    default:
      throw new Error(`An approval state this code does not know: ${JSON.stringify(found.status satisfies never)}`);
  }
}

/** What the approved action did, and what the model reads of it. */
export type ActionResult = { status: ActionStatus; result: string };

type Prepared =
  | { kind: "call"; tool: RoomTool; args: Record<string, unknown> }
  | { kind: "not_allowed" }
  | { kind: "begun"; status: ActionStatus | "executing" };

/**
 * #386 (E5): the approved write runs, once, as approved. Under the Room's lock it checks again that the Room's
 * permissions are the version of the generation that asked (`permissionsVersion`), that whoever asked still reads the
 * Room and the agent is in it, that the Tool still applies in the Room and the agent's version has it, with the
 * operation; then the action goes `null → executing` by a compare-and-set, so a repeated call, or one of many at once,
 * never calls the server again. A check that fails leaves `not_allowed`, with nothing called. The arguments are the
 * `approval.requested` event's, checked against the hash of the approval's row. The call ends `executed`, or `failed`
 * when the Tool refused it or did not answer in time; `action.finished` tells the Room its state, never its result.
 */
export async function executeAction(
  deps: ActDeps & ToolGatewayDeps,
  auth: AuthContext,
  input: { runId: string; approvalId: string; permissionsVersion: number },
): Promise<Result<ActionResult, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const startedAt = performance.now();
  const prepared = await deps.db.transaction((tx) => prepare(tx, deps, auth, run, input));
  const ids = {
    approvalId: toPublicId("approval", input.approvalId),
    runId: toPublicId("run", run.id),
    roomId: toPublicId("room", run.roomId),
  };
  if (prepared.kind === "begun") {
    // A repeated execution: the first one called the server, or is calling it; it never runs again.
    deps.logger.info("action execution repeated", { ...ids, status: prepared.status });
    if (prepared.status === "executing") return ok({ status: "interrupted", result: INTERRUPTED });
    return ok({ status: prepared.status, result: ENDED_EARLIER(prepared.status) });
  }
  if (prepared.kind === "not_allowed") {
    await recordFinished(deps, auth, run, input.approvalId, "not_allowed");
    deps.logger.info("action executed", { ...ids, status: "not_allowed" });
    return ok({ status: "not_allowed", result: NOT_ALLOWED });
  }
  const { tool, args } = prepared;
  const { operation } = await requireApproval(deps.db, auth, input.approvalId);
  const ended = await call(deps, auth, tool, operation, args);
  await deps.db.transaction(async (tx) => {
    await moveAction(tx, auth, { approvalId: input.approvalId, from: ["executing"], to: ended.status });
  });
  await recordFinished(deps, auth, run, input.approvalId, ended.status);
  // ADR-0014: ids, the operation's name, how it ended and how long it took; never an argument nor the result. The
  // source of `agora.action.count`.
  deps.logger.info("action executed", {
    ...ids,
    toolId: toPublicId("tool", tool.id),
    operation,
    status: ended.status,
    durationMs: Math.round(performance.now() - startedAt),
  });
  return ok(ended);
}

/**
 * #386: the execution of the approved action stopped with its worker, or Temporal gave it up: whatever it did is not
 * known, and it is never tried again (`interrupted`). An action that ended before keeps how it ended.
 */
export async function interruptAction(
  deps: ActDeps,
  auth: AuthContext,
  input: { runId: string; approvalId: string },
): Promise<Result<ActionResult, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const moved = await deps.db.transaction((tx) =>
    moveAction(tx, auth, { approvalId: input.approvalId, from: [null, "executing"], to: "interrupted" }),
  );
  const status = moved ? "interrupted" : (await requireApproval(deps.db, auth, input.approvalId)).actionStatus;
  if (status === null || status === "executing") throw new Error("An interrupted action has no end");
  await recordFinished(deps, auth, run, input.approvalId, status);
  if (moved) {
    deps.logger.warn("action executed", {
      approvalId: toPublicId("approval", input.approvalId),
      runId: toPublicId("run", run.id),
      status,
    });
  }
  return ok({ status, result: status === "interrupted" ? INTERRUPTED : ENDED_EARLIER(status) });
}

async function prepare(
  tx: Tx,
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  input: { approvalId: string; permissionsVersion: number },
): Promise<Prepared> {
  await lockRoom(tx, auth, run.roomId);
  const approval = await requireApproval(tx, auth, input.approvalId);
  if (approval.runId !== run.id || approval.status !== "approved") {
    throw new Error("An action ran without its run's approval");
  }
  if (approval.actionStatus !== null) return { kind: "begun", status: approval.actionStatus };
  const tool = await toolAllowed(tx, deps, auth, run, approval, input.permissionsVersion);
  if (tool === undefined) {
    await moveAction(tx, auth, { approvalId: approval.id, from: [null], to: "not_allowed" });
    return { kind: "not_allowed" };
  }
  const requested = await findEventByEventId(tx, auth, run.roomId, approvalRequestEventId(run.id, approval.park));
  if (requested?.type !== "approval.requested") throw new Error("An approval has no request in its Room");
  const { args } = requested.payload;
  // The log of the Room is never changed (ADR-0010): a different hash is a broken invariant, and nothing is called.
  if (hashOfArgs(args) !== approval.argsHash) throw new Error("An approval's arguments do not match its request");
  await moveAction(tx, auth, { approvalId: approval.id, from: [null], to: "executing" });
  return { kind: "call", tool, args };
}

/** The Tool, when the Room still allows the approved write now; under the Room's lock, in `tx`. */
async function toolAllowed(
  tx: Tx,
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  approval: ApprovalRecord,
  permissionsVersion: number,
): Promise<RoomTool | undefined> {
  if ((await findPermissionsVersion(tx, auth, run.roomId)) !== permissionsVersion) return undefined;
  if (!(await runMayAnswer({ db: tx, logger: deps.logger }, auth, run)).ok) return undefined;
  const agentToolIds = (await agentTools.versionToolIds(tx, auth, [run.agentVersionId])).get(run.agentVersionId) ?? [];
  const tool = (await listRoomTools(tx, auth, run.roomId, agentToolIds)).find((each) => each.id === approval.toolId);
  const operation = tool?.operations.find((each) => each.name === approval.operation);
  return operation !== undefined && operation.access !== "read" ? tool : undefined;
}

/** The one call of the write, with the token the vault holds now. */
async function call(
  deps: ActDeps & ToolGatewayDeps,
  auth: AuthContext,
  tool: RoomTool,
  operation: string,
  args: Record<string, unknown>,
): Promise<{ status: "executed" | "failed"; result: string }> {
  const token = await deps.toolTokens.readToolToken({ workspaceId: auth.workspaceId, credentialId: tool.credentialId });
  if (!token.ok) return { status: "failed", result: VAULT_UNAVAILABLE };
  const called = await deps.toolServer.callOperation(
    { url: tool.serverUrl, token: token.value.token },
    { operation, args, timeoutMs: WRITE_TIMEOUT_MS },
  );
  if (!called.ok) {
    if (called.error.code !== "token_refused") return { status: "failed", result: UNKNOWN };
    await markToolNeedsReconnecting(deps, auth, tool, token.value.grant);
    return { status: "failed", result: TOKEN_REFUSED };
  }
  return { status: called.value.isError ? "failed" : "executed", result: labelled(tool, operation, called.value) };
}

async function requireApproval(db: Deps["db"] | Tx, auth: AuthContext, approvalId: string): Promise<ApprovalRecord> {
  const found = await findApproval(db, auth, approvalId);
  if (!found) throw new Error("An approval a run acts on was not found");
  return found;
}

/** `action.finished`, by the system, once whoever repeats it: the approval's row moved before. */
async function recordFinished(
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  approvalId: string,
  status: ActionStatus,
): Promise<void> {
  const written = await appendEvent(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: actionFinishedEventId(approvalId),
      type: "action.finished",
      author: { type: "system" },
      payload: { approvalId, runId: run.id, status },
    },
    // The system records a change already made (ADR-0030).
    { authorize: async () => ok(undefined) },
  );
  if (!written.ok) throw new Error(`An action's end could not be written: ${written.error.code}`);
}
