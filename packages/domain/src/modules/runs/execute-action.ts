import { toPublicId } from "@agora/contracts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdMemberRole } from "../identity/index.ts";
import {
  holdApprovalGround,
  holdOperationRevision,
  listRoomTools,
  markToolNeedsReconnecting,
  type RoomTool,
  runToolIds,
} from "../library/index.ts";
import { canManageTools, canRunWithoutApproval } from "../policy/index.ts";
import { findEventByEventId, findPermissionsVersion, lockRoom } from "../rooms/index.ts";
import { type ActDeps, type ActionResult, finished, recorded, requireApproval } from "./action-end.ts";
import { hashOfArgs } from "./approval-args.ts";
import { findApprovalRule } from "./approval-rules.repo.ts";
import { type ApprovalRecord, type ApprovalStatus, transitionApproval } from "./approvals.repo.ts";
import { labelled } from "./operation-tools.ts";
import { runMayAnswer } from "./run-access.ts";
import { approvalRequestEventId } from "./run-event-id.ts";
import { findRun, type RunRecord } from "./runs.repo.ts";
import type { ToolGatewayDeps } from "./tool-gateway.ts";

/** E2: how long a write may take. */
const WRITE_TIMEOUT_MS = 60_000;

// #386 (E5 of epic #4): what the model reads of an approved write that did not run as asked.
const NOT_ALLOWED = "This action is no longer allowed in this Room: it was not done.";
const UNKNOWN =
  "The Tool did not answer in time: whether the action was done is not known, and it will not be tried again.";
const VAULT_UNAVAILABLE = "The Tool's account could not be read: the action was not done.";
// #1402 (amends ADR-0063): a 403, a 429 and an operation the server no longer has each say the action was not done.
const FORBIDDEN = "The Tool's account has no access to this: the action was not done.";
const OPERATION_MISSING =
  "The Tool changed and no longer has this operation: the action was not done. An Owner of the workspace can update its list of operations.";
const rateLimited = (retryAfterSeconds: number | null) =>
  `The Tool's server is rate limited: the action was not done. ${retryAfterSeconds === null ? "Try again later." : `Try again after ${retryAfterSeconds} s.`}`;
const TOKEN_REFUSED = "The Tool's account needs reconnecting by an Owner of the workspace: the action was not done.";
// #625: on a personal Tool, the account of who asked, which they reconnect themselves.
const OWN_ACCOUNT_REFUSED =
  "Your own account on this Tool needs reconnecting, in My accounts: the action was not done.";
// An interruption that came while the execution was under way stands (ADR-0069): what the Tool answered is not used.
const CALLED_THEN_INTERRUPTED =
  "This action was interrupted while the Tool was called: the Tool may have done it, its answer is not used, and it will not be tried again.";
// #626: the account was connected for a write, which still waits for its owner's decision.
const ACCOUNT_THEN_APPROVAL =
  "Your own account is now connected. This action changes something, so it needs your approval: ask for it again.";
const INTERRUPTED_BEFORE_CALL =
  "This action was interrupted before the Tool was called: it was not done, and it will not be tried again.";

type Prepared =
  | { kind: "call"; tool: RoomTool; operation: string; args: Record<string, unknown> }
  | { kind: "refused"; result: string }
  | { kind: "begun"; status: ApprovalStatus };

/**
 * #386 (E5, ADR-0069): the approved write runs, once, as approved. Under the Room's lock it checks again that the
 * Room's permissions are the version of the generation that asked (`permissionsVersion`), that whoever asked still
 * reads the Room and the agent is in it, that the Tool still applies in the Room and the agent's version has it, with
 * the operation, and that the `approval.requested` event's arguments have the approval's hash; then the approval goes
 * `approved → executing`. The Tool is called only when that compare-and-set returned the row: a repeated call, one of
 * many at once, or one an interruption came before, calls nothing. A check that fails moves it `approved →
 * not_allowed`, with nothing called. The call ends `executing → executed`, or `failed` when the Tool refused it or did
 * not answer in time, by a compare-and-set too; an interruption that came first stands, and the record stays
 * `interrupted` though the Tool was called: the run reads that its answer is not used. Every move that loses answers
 * the state the database returned (`transitionApproval`), never one presumed; `action.finished` tells the Room that
 * state, never the Tool's result.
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
  if (prepared.kind === "refused") {
    deps.logger.info("action executed", { ...ids, status: "not_allowed" });
    return ok(await finished(deps, auth, run, input.approvalId, "not_allowed", prepared.result));
  }
  if (prepared.kind === "begun") {
    const { status } = prepared;
    // A repeated execution, or one an interruption came before: it never calls the server.
    deps.logger.info("action execution repeated", { ...ids, status });
    return ok(await recorded(deps, auth, run, input.approvalId, status));
  }
  const { tool, operation, args } = prepared;
  const called = await call(deps, auth, tool, operation, args);
  const { moved, approval } = await deps.db.transaction((tx) =>
    transitionApproval(tx, auth, { approvalId: input.approvalId, from: "executing", to: called.status }),
  );
  // ADR-0014: ids, the operation's name, how it ended as recorded, how the call ended and how long it took; never an
  // argument nor the result. The source of `agora.action.count`.
  deps.logger.info("action executed", {
    ...ids,
    toolId: toPublicId("tool", tool.id),
    operation,
    status: approval.status,
    callStatus: called.status,
    ...(called.outcome !== undefined && { callOutcome: called.outcome }),
    durationMs: Math.round(performance.now() - startedAt),
  });
  if (moved) {
    const ended = await finished(deps, auth, run, input.approvalId, called.status, called.result);
    return ok(called.outcome === undefined ? ended : { ...ended, outcome: called.outcome });
  }
  if (approval.status === "interrupted") {
    // Interrupted while the Tool was called: the record stands, and the run reads that, not what the Tool answered.
    const result = called.reached ? CALLED_THEN_INTERRUPTED : INTERRUPTED_BEFORE_CALL;
    return ok(await finished(deps, auth, run, input.approvalId, "interrupted", result, called.reached));
  }
  return ok(await recorded(deps, auth, run, input.approvalId, approval.status));
}

async function prepare(
  tx: Tx,
  deps: ActDeps,
  auth: AuthContext,
  run: RunRecord,
  input: { approvalId: string; permissionsVersion: number },
): Promise<Prepared> {
  // ADR-0168, ADR-0026: the row of the Owner who set the level that approved the write, held `FOR SHARE` before the
  // Room's lock, in the order a change of their role takes them (their row, then their Rooms): they stay an Owner until
  // the transition commits, and the two never wait for each other. Who decided an approval never changes once it is.
  const decided = await requireApproval(tx, auth, input.approvalId);
  const granterRole =
    decided.byLevel && decided.decidedBy !== null ? await holdMemberRole(tx, auth, decided.decidedBy) : null;
  await lockRoom(tx, auth, run.roomId);
  const approval = await requireApproval(tx, auth, input.approvalId);
  if (approval.runId !== run.id) throw new Error("An action ran without its run's approval");
  if (approval.status !== "approved") return { kind: "begun", status: approval.status };
  const tool = await toolAllowed(tx, deps, auth, run, approval, input.permissionsVersion);
  // #626: a write the run asked the account for still needs its own decision: the model asks again, now that it can.
  const asksAgain =
    tool !== undefined &&
    approval.kind === "account" &&
    !tool.operations.some((each) => each.name === approval.operation && each.access === "read");
  // ADR-0119: a rule revoked after it approved the request, under this same lock, no longer lets the action run.
  // #1407: nor one of another revision of the operation than the one in force, held with a share lock until the
  // transition to `executing` commits, so a refresh changing the operation waits for it instead of slipping between.
  const ruleRevoked = approval.ruleId !== null && !(await ruleStillHolds(tx, auth, approval));
  // ADR-0168: nor an approval by a rule or by the agent's level whose ground is gone under this lock: the operation
  // became sensitive, the level changed, whoever set it is no longer an Owner, or the operation is another revision.
  // A person decides it again on a new request.
  const automaticLost =
    (approval.ruleId !== null || approval.byLevel) &&
    !(await automaticStillHolds(tx, auth, run, approval, granterRole));
  if (tool === undefined || asksAgain || ruleRevoked || automaticLost) {
    const refused = await transitionApproval(tx, auth, {
      approvalId: approval.id,
      from: "approved",
      to: "not_allowed",
    });
    // Lost to an interruption that waited on the row: that state is the answer.
    return refused.moved && refused.approval.status === "not_allowed"
      ? { kind: "refused", result: asksAgain ? ACCOUNT_THEN_APPROVAL : NOT_ALLOWED }
      : { kind: "begun", status: refused.approval.status };
  }
  const requested = await findEventByEventId(tx, auth, run.roomId, approvalRequestEventId(run.id, approval.park));
  if (requested?.type !== "approval.requested") throw new Error("An approval has no request in its Room");
  const { args } = requested.payload;
  // The log of the Room is never changed (ADR-0010): a different hash is a broken invariant, and nothing is called.
  if (hashOfArgs(args) !== approval.argsHash) throw new Error("An approval's arguments do not match its request");
  const begun = await transitionApproval(tx, auth, { approvalId: approval.id, from: "approved", to: "executing" });
  // An interruption does not take the Room's lock, so only the row returned lets the Tool be called.
  if (!begun.moved || begun.approval.status !== "executing") return { kind: "begun", status: begun.approval.status };
  return { kind: "call", tool, operation: approval.operation, args };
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
  // #644: the Tools of the version and of its Skills, as the run was offered them (ADR-0080).
  const agentToolIds = await runToolIds(tx, auth, run.agentVersionId);
  const tool = (await listRoomTools(tx, auth, run.roomId, run.agentId, agentToolIds)).find(
    (each) => each.id === approval.toolId,
  );
  // #626: the requester's account must be connected now; a read runs too when the run waited for it.
  if (tool === undefined || tool.accountMissing) return undefined;
  const operation = tool.operations.find((each) => each.name === approval.operation);
  return operation !== undefined && (approval.kind === "account" || operation.access !== "read") ? tool : undefined;
}

/** The one call of the write, with the token the vault holds now. */
async function call(
  deps: ActDeps & ToolGatewayDeps,
  auth: AuthContext,
  tool: RoomTool,
  operation: string,
  args: Record<string, unknown>,
): Promise<{
  status: "executed" | "failed";
  result: string;
  reached: boolean;
  outcome?: NonNullable<ActionResult["outcome"]>;
}> {
  const token = await deps.toolTokens.readToolToken({
    workspaceId: auth.workspaceId,
    credentialId: tool.credentialId,
    ...(tool.accountOwner === null ? {} : { userId: tool.accountOwner }),
  });
  if (!token.ok) {
    if (token.error.code !== "credential_invalid")
      return { status: "failed", result: VAULT_UNAVAILABLE, reached: false };
    // #642 (ADR-0077): the vault's renewal met `invalid_grant`, which is the server refusing the account too.
    await markToolNeedsReconnecting(deps, auth, tool, tool.credentialGrant);
    return {
      status: "failed",
      result: tool.accountOwner === null ? TOKEN_REFUSED : OWN_ACCOUNT_REFUSED,
      reached: false,
    };
  }
  const called = await deps.toolServer.callOperation(
    { url: tool.serverUrl, token: token.value.token },
    { operation, args, timeoutMs: WRITE_TIMEOUT_MS },
  );
  if (!called.ok) {
    switch (called.error.code) {
      case "token_refused":
        await markToolNeedsReconnecting(deps, auth, tool, token.value.grant);
        return {
          status: "failed",
          result: tool.accountOwner === null ? TOKEN_REFUSED : OWN_ACCOUNT_REFUSED,
          reached: true,
        };
      case "forbidden":
        return { status: "failed", result: FORBIDDEN, reached: true, outcome: "forbidden" };
      case "rate_limited":
        return {
          status: "failed",
          result: rateLimited(called.error.retryAfterSeconds),
          reached: true,
          outcome: "rate_limited",
        };
      case "operation_missing":
        return { status: "failed", result: OPERATION_MISSING, reached: true, outcome: "operation_missing" };
      default:
        return { status: "failed", result: UNKNOWN, reached: true };
    }
  }
  return {
    status: called.value.isError ? "failed" : "executed",
    result: labelled(tool, operation, called.value),
    reached: true,
  };
}

/**
 * #1407: the rule that approved the request still holds: not revoked, and given for the revision of the operation in
 * force, which stays held (`FOR SHARE`) until the caller's transaction ends.
 */
/**
 * ADR-0168: whether what let the write run without a person still holds now, in `tx` under the Room's lock, its
 * ground held until the transition commits (`holdApprovalGround`, and the granter's member row, held by `prepare`
 * before the Room's): never for a
 * sensitive operation; for one the level approved, the agent's level still lets it run, set by the same person, who is
 * still an Owner, and the operation is in the revision the request was written under.
 */
async function automaticStillHolds(
  tx: Tx,
  auth: AuthContext,
  run: RunRecord,
  approval: ApprovalRecord,
  granterRole: WorkspaceRole | null,
) {
  const ground = await holdApprovalGround(tx, auth, {
    agentId: run.agentId,
    toolId: approval.toolId,
    operation: approval.operation,
  });
  if (!ground || ground.access === "sensitive") return false;
  if (!approval.byLevel) return true;
  const { level } = ground;
  if (!level || level.grantedBy !== approval.decidedBy) return false;
  if (!canRunWithoutApproval({ level: level.level, access: ground.access, accountMode: ground.accountMode })) {
    return false;
  }
  // The granter's role, read with their row held before the Room's lock (`prepare`).
  if (granterRole === null || !canManageTools({ role: granterRole })) return false;
  return approval.operationRevisionId === null || ground.revisionId === approval.operationRevisionId;
}

async function ruleStillHolds(
  tx: Tx,
  auth: AuthContext,
  approval: { ruleId: string | null; toolId: string; operation: string },
): Promise<boolean> {
  if (approval.ruleId === null) return false;
  const held = await holdOperationRevision(tx, auth, approval.toolId, approval.operation);
  const rule = await findApprovalRule(tx, auth, approval.ruleId);
  return rule !== undefined && !rule.revoked && held !== undefined && rule.operationRevisionId === held;
}
