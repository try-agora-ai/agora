import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findToolAccountMode } from "../library/index.ts";
import {
  announceAttention,
  appendEvent,
  findPermissionsVersion,
  isRoomArchived,
  stopAgentWriting,
} from "../rooms/index.ts";
import { hashOfArgs } from "./approval-args.ts";
import { pushApprovalRequest } from "./approval-push.ts";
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
  | { kind: "requested"; approvalId: string; expiresAt: Date; noticed: number }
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
  const facts = { roomVersion: 0 };
  const gate = async (tx: Tx): Promise<Result<void, { code: "permissions_changed" }>> => {
    const current = await findPermissionsVersion(tx, auth, run.roomId);
    // The Room is locked, so it is there: the run points at it, and Rooms are never deleted (ADR-0024).
    if (current === undefined) throw new Error("The Room of a run was not found under its lock");
    facts.roomVersion = current;
    const request = { text: "", permissionsVersion: input.permissionsVersion };
    const decided = checkBeforePost(run, request, { permissionsVersion: current, citedOutside: 0 });
    return decided.decision === "release" ? ok(undefined) : err({ code: "permissions_changed" });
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
      payload: {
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
      },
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
        await insertApproval(tx, auth, {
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
        });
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
  const noticed = written.value.resent || action.needsAccount ? 0 : await announceAttention(deps, auth, run.roomId);
  if (!written.value.resent) {
    // ADR-0117: and a browser notification to whoever it waits on and does not have the app open.
    await pushApprovalRequest(deps, auth, {
      roomId: run.roomId,
      agentId: run.agentId,
      kind: action.needsAccount ? "account" : "write",
      personalTool: personal,
    });
    // ADR-0014: ids and the operation's name, configuration of the workspace; never an argument.
    deps.logger.info("approval requested", {
      ...ids,
      approvalId: toPublicId("approval", stored.payload.approvalId),
      toolId: toPublicId("tool", action.toolId),
      operation: action.operation,
    });
  }
  return ok({
    kind: "requested",
    approvalId: stored.payload.approvalId,
    expiresAt: new Date(stored.payload.expiresAt),
    noticed,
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
