import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { ensureMetis, findAgentRecord } from "../agents/index.ts";
import type { RunRefusal } from "../billing/index.ts";
import { mayTalkToAgent } from "../library/index.ts";
import { canAgentAnswer, canRetryRun, type RoomKind } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendEvent,
  listRoomAgentIds,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import { admitQueuedRunIn, logRunRefused } from "./run-admission.ts";
import { retryEventId } from "./run-event-id.ts";
import { findRun, hasRunInProgress, insertRetryRun, markRunDismissed, STOPPED_BY_PERSON } from "./runs.repo.ts";

type RetryRunError =
  | RoomNotFound
  | { code: "run_not_found" }
  | { code: "cannot_retry_run" }
  | { code: "run_not_retryable" }
  | { code: "agent_assist_unavailable" }
  | { code: "room_archived" };

/**
 * "Try again" on the Room's line of a run that failed or stopped at a limit (#233, founder's decision of 2026-10-17):
 * a new run for the same message and agent, with the agent's version of now, asked by whoever clicked, which keeps
 * the id of the run it repeats. The line goes for everyone: the repeated run is marked dismissed in the same
 * transaction, under the Room's lock, and the new run's queued event says which run it repeats. Only who asked for
 * the run and the Room's admins may (`canRetryRun`). Every click, by anyone, finds the run the first one launched
 * (`retried: false`): the event id comes from the repeated run, and the unique index on `retry_of` refuses a second.
 * A run cancelled, done, or whose line was dismissed, or whose agent is no longer in the Room, is not launched again.
 * #1158 (ADR-0071, amended): a run a person stopped or removed from the queue is tried again the same way, by the same
 * people; it has no line to dismiss, so it stays as it was, and the run that repeats it is what says it was tried.
 */
export async function retryRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "modelProviders" | "billing">,
  auth: AuthContext,
  input: { roomId: string; runId: string },
): Promise<Result<{ runId: string; retried: boolean }, RetryRunError>> {
  const original = await findRun(deps.db, auth, input.runId);
  if (!original || original.roomId !== input.roomId) {
    // A run that is not of this Room reads the same as one that does not exist, once the Room itself may be read.
    const access = await requireRoomAccess(deps, auth, input.roomId);
    return access.ok ? err({ code: "run_not_found" }) : access;
  }
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const { conversationAgentId } = access.value;
  // ADR-0169: a conversation with a catalog agent is there only while the person talks to that agent.
  if (conversationAgentId !== undefined) {
    if (!(await mayTalkToAgent(deps.db, auth, conversationAgentId))) return err({ code: "room_not_found" });
  } else if (access.value.kind === "personal") {
    const identity = await ensureMetis(deps, auth);
    if (!identity.ok) return identity;
  }
  const now = deps.clock.now();
  const runId = uuidv7(now);
  let kind: RoomKind;
  let refused: { seq: number; reason: RunRefusal } | undefined;
  const outcome = await appendEvent<RetryRunError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: retryEventId(original.id),
      type: "run.state_changed",
      author: { type: "system" },
      payload: {
        runId,
        agentId: original.agentId,
        status: "queued",
        triggerSeq: original.triggerSeq,
        retryOf: original.id,
      },
    },
    {
      // ADR-0030: the permission comes first under the lock, with the role the person has in the Room now.
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!access.ok) return access;
        if (!canRetryRun(auth, { ...access.value, requestedBy: original.requestedBy })) {
          return err({ code: "cannot_retry_run" });
        }
        kind = access.value.kind;
        // #439: an archived Room launches nothing again until it is restored.
        return access.value.archived ? err({ code: "room_archived" }) : ok(undefined);
      },
      change: async (tx) => {
        const current = await findRun(tx, auth, original.id);
        // #1158: a person's stop is tried again; a run the Temporal cancelled (#37) keeps only Dismiss (ADR-0040).
        const stopped =
          current?.status === "cancelled" && STOPPED_BY_PERSON.some((outcome) => outcome === current.outcome);
        if (current?.status !== "failed" && current?.status !== "limit_reached" && !stopped)
          return err({ code: "run_not_retryable" });
        // An agent taken out of the Room, or archived in the catalog, answers no one there (#16, #19).
        const agent = await findAgentRecord(tx, auth, original.agentId);
        const inRoom = await listRoomAgentIds(tx, auth, input.roomId);
        // appendEvent runs change only after authorize succeeds, under the same Room lock.
        if (
          // Stryker disable next-line OptionalChaining: the run's agent is a foreign key in the same workspace, and agents are never deleted (ADR-0024), so the record is always there.
          agent?.status !== "active" ||
          !canAgentAnswer(auth, {
            kind,
            origin: agent.origin,
            // ADR-0169: in a personal conversation, the agent it was opened with.
            inRoom: kind === "personal" ? conversationAgentId === original.agentId : inRoom.includes(original.agentId),
          })
        )
          return err({ code: "run_not_retryable" });
        // ADR-0097: one run at work in a personal conversation; its line offers this again when that run ends.
        if (kind === "personal" && (await hasRunInProgress(tx, auth, input.roomId)))
          return err({ code: "run_not_retryable" });
        // False when someone dismissed the line already: nothing is left to try again. A stopped run has no line, and
        // is never dismissed (`run_dismissed_status_check`): a second try finds this event's id, before `change`.
        if (!stopped && !(await markRunDismissed(tx, auth, { roomId: input.roomId, runId: original.id, at: now }))) {
          return err({ code: "run_not_retryable" });
        }
        await insertRetryRun(tx, auth, {
          id: runId,
          retryOf: original.id,
          roomId: input.roomId,
          agentId: original.agentId,
          agentVersionId: agent.current.id,
          triggerSeq: original.triggerSeq,
          createdAt: now,
        });
        return ok(undefined);
      },
      // ADR-0151: a Run tried again is admitted as a new one: with its reservation of credits, or refused.
      after: async (tx) => {
        refused = await admitQueuedRunIn(tx, deps, auth, {
          runId,
          roomId: input.roomId,
          agentId: original.agentId,
          triggerSeq: original.triggerSeq,
          requestedBy: auth.userId,
        });
      },
    },
  );
  if (!outcome.ok) {
    // The event id is the repeated run's own, and only the system writes it.
    if (outcome.error.code === "event_id_conflict") throw new Error("A retried run's queued event id is taken");
    return err(outcome.error);
  }
  const { event, resent } = outcome.value;
  if (event.type !== "run.state_changed") throw new Error("The queued event of a retried run has another type");
  const retry = resent
    ? await findRun(deps.db, auth, event.payload.runId)
    : { id: runId, status: refused === undefined ? "queued" : "limit_reached", requestedBy: auth.userId };
  if (!retry) throw new Error("A retried run's queued event has no run");
  const ids = {
    runId: toPublicId("run", retry.id),
    roomId: toPublicId("room", input.roomId),
    agentId: toPublicId("agent", original.agentId),
    retryOf: toPublicId("run", original.id),
  };
  // ADR-0014: ids and state only. The source of the counter of runs created, as `queueRuns` writes it.
  if (!resent) deps.logger.info("run created", { ...ids, status: "queued" });
  if (!resent && refused !== undefined) {
    logRunRefused(deps.logger, { runId: retry.id, roomId: input.roomId, agentId: original.agentId }, refused.reason);
    await announceRoomEvent(deps, { roomId: input.roomId, seq: refused.seq });
  }
  // ADR-0034: the fast path, as for a mention; a launch that fails leaves the run queued for the worker's sweep. A run
  // that already started or ended is not launched again, and one someone else asked for is left to the sweep, which
  // launches it with their role.
  if (retry.status === "queued" && retry.requestedBy === auth.userId) {
    try {
      await deps.runLauncher.launch({
        runId: retry.id,
        roomId: input.roomId,
        agentId: original.agentId,
        workspaceId: auth.workspaceId,
        requestedBy: auth.userId,
        role: auth.role,
        retryOf: original.id,
      });
    } catch (error) {
      deps.logger.warn("run launch failed", { ...ids, ...errorFields(error) });
    }
  }
  return ok({ runId: retry.id, retried: !resent });
}
