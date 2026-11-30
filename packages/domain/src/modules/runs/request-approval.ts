import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import {
  findOperationAccess,
  findToolAccountMode,
  findToolCatalogId,
  findWriteLevel,
  holdOperationRevision,
} from "../library/index.ts";
import { canMakeApprovalRule, canManageTools, canRunWithoutApproval } from "../policy/index.ts";
import {
  announceAttention,
  appendEvent,
  findPermissionsVersion,
  insertApprovalEntry,
  isRoomArchived,
  requireRoomAccess,
  stopAgentWriting,
} from "../rooms/index.ts";
import { hashOfArgs } from "./approval-args.ts";
import { pushApprovalRequest } from "./approval-push.ts";
import { findMatchingApprovalRules } from "./approval-rules.repo.ts";
import { findApprovalOfPark, insertApproval } from "./approvals.repo.ts";
import { checkBeforePost } from "./check-before-post.ts";
import { type Ended, endRun } from "./end-run-without-reply.ts";
import { runMayAnswer } from "./run-access.ts";
import { approvalRequestEventId, parkedEventId } from "./run-event-id.ts";
import { findRun, isRunStopped, type RunRecord, transitionRun } from "./runs.repo.ts";
import type { PendingAction } from "./tool-gateway.ts";

type RequestDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher"> & { webPush?: Deps["webPush"] };

type RequestApprovalError = { code: "run_not_found" } | { code: "run_not_in_state" } | { code: "permissions_changed" };

/**
 * The request is in the Room and the run waits for it, with how many of its members were told (#388); or the run
 * ended, as whoever asked lost the Room.
 */
type Requested =
  | {
      kind: "requested";
      approvalId: string;
      expiresAt: Date;
      noticed: number;
      /** ADR-0168: who let it run without asking now: a standing rule, or the agent's level; absent, it asks a person. */
      approvedBy?: "rule" | "level";
    }
  | { kind: "ended"; ended: Ended };

/**
 * #386 (E5, E11 of epic #4): the run asks the Room to approve the write its model asked for. `approval.requested`, by
 * the agent, with every argument as it will run (P3), the approval's row with their hash and its deadline, and the run
 * `awaiting_approval`, commit together under the Room's lock, after the gate: the second writer as an agent, it asks
 * `checkBeforePost` as the post does, so a request generated with another version of the Room's permissions writes
 * nothing and answers `permissions_changed`, and the run generates again (ADR-0056). Whoever asked no longer reading
 * the Room, or the agent taken out of it, ends the run as at the post (#19). `park` is the run's wait, from 1: a retry
 * finds the request it wrote. Ends the agent's writing: it waits.
 */
export async function requestApproval(
  deps: RequestDeps,
  auth: AuthContext,
  input: { runId: string; park: number; permissionsVersion: number; action: PendingAction; ttlMs: number },
): Promise<Result<Requested, RequestApprovalError>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const { action } = input;
  const now = deps.clock.now();
  const ids = {
    runId: toPublicId("run", run.id),
    roomId: toPublicId("room", run.roomId),
    agentId: toPublicId("agent", run.agentId),
  };
  // A retry after the commit finds the request it wrote, which the gate let in then: it is not asked again, as the
  // Room's permissions may have moved since, with the request already in the Room.
  const earlier = await findApprovalOfPark(deps.db, auth, run.id, input.park);
  if (earlier) {
    await parkRun(deps, auth, run, input.park);
    return ok({ kind: "requested", approvalId: earlier.id, expiresAt: earlier.expiresAt, noticed: 0 });
  }
  const approvalId = uuidv7(now);
  const expiresAt = new Date(now.getTime() + input.ttlMs);
  // #693 (D2): a write with the own account of who asked, on a personal Tool, is theirs alone to decide; the Room says so.
  const personal = (await findToolAccountMode(deps.db, auth, action.toolId)) === "personal";
  const toolServer = await findToolCatalogId(deps.db, auth, action.toolId);
  const facts = { roomVersion: 0 };
  // ADR-0119: the standing rule that approves this request, chosen under the Room's lock.
  let byRule: { ruleId: string; createdBy: string; role: AuthContext["role"] } | undefined;
  // ADR-0168: or the agent's "Read and write" level on the Tool, in the name of the Owner who set it.
  let byLevel: { grantedBy: string; role: AuthContext["role"] } | undefined;
  let operationRevisionId: string | null = null;
  const payload: {
    approvalId: string;
    runId: string;
    requestedBy: string;
    toolId: string;
    toolName: string;
    operation: string;
    args: Record<string, unknown>;
    expiresAt: string;
    accountOwner?: string;
    needsAccount?: true;
    toolServer?: string;
    rule?: { ruleId: string; createdBy: string };
    byLevel?: { grantedBy: string };
  } = {
    approvalId,
    runId: run.id,
    requestedBy: run.requestedBy,
    toolId: action.toolId,
    toolName: action.toolName,
    operation: action.operation,
    args: action.args,
    expiresAt: expiresAt.toISOString(),
    ...(personal ? { accountOwner: run.requestedBy } : {}),
    // #626: what the run waits for is the requester's own account, which their connecting gives.
    ...(action.needsAccount ? { needsAccount: true as const } : {}),
    ...(toolServer !== null ? { toolServer } : {}),
  };
  /**
   * ADR-0119: the first active rule of the agent's operation (the Room's own, then every Room's) whose creator could
   * still approve this write here, read under the Room's lock; nothing for a request for an account.
   */
  const ruleThatApproves = async (tx: Tx) => {
    // #1407: an operation the Tool no longer offers has no revision, and no rule approves it.
    if (action.needsAccount || operationRevisionId === null) return undefined;
    // ADR-0168: a sensitive operation asks a person every time, whatever rule was made for it.
    const sensitive =
      (await findOperationAccess(tx, auth, { toolId: action.toolId, operation: action.operation })) === "sensitive";
    if (sensitive) return undefined;
    const rules = await findMatchingApprovalRules(tx, auth, {
      agentId: run.agentId,
      toolId: action.toolId,
      operation: action.operation,
      roomId: run.roomId,
    });
    for (const rule of rules) {
      const role = await findActiveRole(tx, auth, rule.createdBy);
      if (role === null) continue;
      const creator: AuthContext = { userId: rule.createdBy, workspaceId: auth.workspaceId, role };
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, creator, run.roomId);
      if (!access.ok) continue;
      const write = { accountOwner: personal ? run.requestedBy : null, kind: "write" as const };
      if (canMakeApprovalRule({ type: "user", userId: rule.createdBy }, access.value, write)) {
        return { ruleId: rule.id, createdBy: rule.createdBy, role };
      }
    }
    return undefined;
  };
  /**
   * ADR-0168: the agent's level lets this write run without asking (`canRunWithoutApproval`), and who set the level is
   * still an Owner, read under the Room's lock; nothing for a request for an account.
   */
  const levelThatApproves = async (tx: Tx) => {
    if (action.needsAccount) return undefined;
    const found = await findWriteLevel(tx, auth, {
      agentId: run.agentId,
      toolId: action.toolId,
      operation: action.operation,
    });
    if (!found || !canRunWithoutApproval(found)) return undefined;
    const role = await findActiveRole(tx, auth, found.grantedBy);
    if (role === null || !canManageTools({ role })) return undefined;
    return { grantedBy: found.grantedBy, role };
  };
  const gate = async (tx: Tx): Promise<Result<void, { code: "permissions_changed" }>> => {
    const current = await findPermissionsVersion(tx, auth, run.roomId);
    // The Room is locked, so it is there: the run points at it, and Rooms are never deleted (ADR-0024).
    if (current === undefined) throw new Error("The Room of a run was not found under its lock");
    facts.roomVersion = current;
    const request = { text: "", permissionsVersion: input.permissionsVersion };
    const decided = checkBeforePost(run, request, { permissionsVersion: current, citedOutside: 0 });
    if (decided.decision !== "release") return err({ code: "permissions_changed" });
    // #1407: the operation's revision, held until the request is written: a refresh changing it waits, so a rule that
    // approves here was given for the revision the request is asked under.
    operationRevisionId = (await holdOperationRevision(tx, auth, action.toolId, action.operation)) ?? null;
    byLevel = await levelThatApproves(tx);
    byRule = byLevel ? undefined : await ruleThatApproves(tx);
    // The event is written after `authorize`, from this same object: the request says the rule approved it.
    if (byRule) payload.rule = { ruleId: byRule.ruleId, createdBy: byRule.createdBy };
    else delete payload.rule;
    if (byLevel) payload.byLevel = { grantedBy: byLevel.grantedBy };
    else delete payload.byLevel;
    return ok(undefined);
  };
  const written = await appendEvent<
    RequestApprovalError | { code: "requester_lost_access" | "agent_not_in_room" | "run_stopped" | "room_archived" }
  >(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: approvalRequestEventId(run.id, input.park),
      type: "approval.requested",
      author: { type: "agent", id: run.agentId },
      payload,
    },
    {
      authorize: async (tx) => {
        // #387: a person stopped the run, and its workflow did not hear it before the request.
        if (await isRunStopped(tx, auth, run.id)) return err({ code: "run_stopped" });
        // #440: as the post, an archived Room asks for no approval, whatever the run heard.
        if (await isRoomArchived(tx, auth, run.roomId)) return err({ code: "room_archived" });
        const allowed = await runMayAnswer({ db: tx, logger: deps.logger }, auth, run);
        return allowed.ok ? gate(tx) : allowed;
      },
      change: async (tx) => {
        if (!(await transitionRun(tx, auth, { runId: run.id, from: "working", to: "awaiting_approval" }))) {
          return err({ code: "run_not_in_state" });
        }
        await insertApproval(
          tx,
          auth,
          {
            id: approvalId,
            roomId: run.roomId,
            runId: run.id,
            park: input.park,
            toolId: action.toolId,
            operation: action.operation,
            argsHash: hashOfArgs(action.args),
            createdAt: now,
            expiresAt,
            kind: action.needsAccount ? "account" : "write",
            operationRevisionId,
          },
          byRule,
          byLevel,
        );
        if (byLevel) {
          // ADR-0168: a write that ran without a person's approval is in the log of audit, which the Owners see, in
          // the name of the Owner who set the level.
          const granter = { userId: byLevel.grantedBy, workspaceId: auth.workspaceId, role: byLevel.role };
          await insertApprovalEntry(tx, granter, {
            id: uuidv7(now),
            type: "approval.auto_approved",
            roomId: run.roomId,
            runId: run.id,
            createdAt: now,
          });
        }
        if (byRule) {
          // E12: the rule's creator decided this write, standing; the log of audit says so, as for a decision by hand.
          const creator = { userId: byRule.createdBy, workspaceId: auth.workspaceId, role: byRule.role };
          await insertApprovalEntry(tx, creator, {
            id: uuidv7(now),
            type: "approval.approved",
            roomId: run.roomId,
            runId: run.id,
            createdAt: now,
          });
        }
        return ok(undefined);
      },
    },
  );
  if (!written.ok) {
    switch (written.error.code) {
      case "requester_lost_access":
      case "agent_not_in_room": {
        const ended = await endRun(deps, auth, run, written.error.code);
        if (!ended.ok) return err(ended.error);
        return ok({ kind: "ended", ended: ended.value });
      }
      // #440: as the post, a run of an archived Room that nobody stopped ends with nothing posted.
      case "room_archived":
      case "run_stopped": {
        // A stopped run cannot end otherwise: `endRun` ends it stopped (`endStoppedRun`), by who stopped it.
        const ended = await endRun(deps, auth, run, "nothing_posted");
        if (!ended.ok) return err(ended.error);
        return ok({ kind: "ended", ended: ended.value });
      }
      case "permissions_changed":
        // ADR-0014: ids and versions, never the request. The source of the gate's redone decisions.
        deps.logger.info("run redone after permissions changed", {
          ...ids,
          runPermissionsVersion: input.permissionsVersion,
          roomPermissionsVersion: facts.roomVersion,
          at: "approval",
        });
        return err({ code: "permissions_changed" });
      case "run_not_in_state":
      case "run_not_found":
        return err(written.error);
      // The Room is never deleted (ADR-0024), the run points at it, and the event id is the run's own.
      case "room_not_found":
      case "event_id_conflict":
        throw new Error(`A run's request for an approval could not be written: ${written.error.code}`);
      default:
        throw new Error(`A refusal this code does not know: ${JSON.stringify(written.error satisfies never)}`);
    }
  }
  const stored = written.value.event;
  if (stored.type !== "approval.requested") throw new Error("A run's request for an approval is another event");
  await parkRun(deps, auth, run, input.park);
  // #388: every active member's list of Rooms marks it, after the commit; a resend was told by the call that wrote it.
  // #626: a request for an account is not counted there, and changes no list.
  // ADR-0119: one a rule approved asks nobody, and the run is told at once, as by a person's decision.
  const ruled = stored.payload.rule !== undefined || stored.payload.byLevel !== undefined;
  const noticed =
    written.value.resent || action.needsAccount || ruled ? 0 : await announceAttention(deps, auth, run.roomId);
  if (ruled) {
    try {
      await deps.runLauncher.tellDecision({ runId: run.id, approvalId: stored.payload.approvalId });
    } catch (error) {
      // The decision is stored: the worker's sweep tells the run again (`resendUnheardDecisions`).
      deps.logger.warn("approval decision not told to the run", { ...ids, ...errorFields(error) });
    }
  }
  if (!written.value.resent) {
    // ADR-0124: and a browser notification to whoever it waits on and does not have the app open; one a rule
    // approved waits on nobody (ADR-0119).
    if (!ruled) {
      await pushApprovalRequest(deps, auth, {
        roomId: run.roomId,
        agentId: run.agentId,
        kind: action.needsAccount ? "account" : "write",
        personalTool: personal,
      });
    }
    // ADR-0014: ids and the operation's name, configuration of the workspace; never an argument.
    deps.logger.info("approval requested", {
      ...ids,
      approvalId: toPublicId("approval", stored.payload.approvalId),
      toolId: toPublicId("tool", action.toolId),
      operation: action.operation,
      ...(stored.payload.rule ? { ruleId: toPublicId("approvalRule", stored.payload.rule.ruleId) } : {}),
      ...(stored.payload.byLevel ? { byLevel: true } : {}),
    });
  }
  return ok({
    kind: "requested",
    approvalId: stored.payload.approvalId,
    expiresAt: new Date(stored.payload.expiresAt),
    noticed,
    ...(stored.payload.byLevel
      ? { approvedBy: "level" as const }
      : stored.payload.rule
        ? { approvedBy: "rule" as const }
        : {}),
  });
}

/**
 * The `run.state_changed` of the run that went to wait, written once for its wait `park` whoever repeats it: the row
 * moved with the request. Ends the agent's writing: it waits.
 */
async function parkRun(deps: RequestDeps, auth: AuthContext, run: RunRecord, park: number): Promise<void> {
  const parked = await appendEvent(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: parkedEventId(run.id, park),
      type: "run.state_changed",
      author: { type: "system" },
      payload: { runId: run.id, agentId: run.agentId, triggerSeq: run.triggerSeq, status: "awaiting_approval" },
    },
    // The system records a change already made (ADR-0030).
    { authorize: async () => ok(undefined) },
  );
  if (!parked.ok) throw new Error(`A run's awaiting_approval state could not be written: ${parked.error.code}`);
  await stopAgentWriting(deps, { roomId: run.roomId, agentId: run.agentId, runId: run.id });
}
