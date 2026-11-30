import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { Logger } from "../../platform/logger.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentRecord } from "../agents/index.ts";
import { admitRunIn, type RunRefusal } from "../billing/index.ts";
import { canAgentAnswer, canPostMessage, type RoomKind } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendEvent,
  appendEventIn,
  findRoomTurnFacts,
  findRoomWelcomeFacts,
  listRoomAgentIds,
  type NewRoomEvent,
  type RoomNotFound,
  type RunStatus,
  requireRoomAccess,
} from "../rooms/index.ts";
import { admitQueuedRunIn, logRunRefused } from "./run-admission.ts";
import { queuedEventId } from "./run-event-id.ts";
import {
  countQueuedRuns,
  findRun,
  hasRunForTrigger,
  insertQueuedRun,
  insertRunWelcome,
  isWelcomed,
} from "./runs.repo.ts";

export type QueuedRun = {
  runId: string;
  agentId: string;
  created: boolean;
  status: RunStatus;
  /**
   * ADR-0151: the seq of the line that refused it at its admission, which the caller announces after the commit, and
   * why (#1349: out of credits, or a held plan).
   */
  refused?: { seq: number; reason: RunRefusal } | undefined;
};

type QueueInput = {
  roomId: string;
  triggerSeq: number;
  agentIds: string[];
  /**
   * #1328: a run of the chat's turn, decided outside the Room's lock while the judge answered. Under the lock, the
   * agent must still be active in the Room and under `maxQueued` requests waiting, as a mention is (#383); and, for an
   * entry nobody called for (`uncalled`), the Room still in `natural` turn-taking. Otherwise no run.
   */
  chatTurn?: { maxQueued: number; uncalled: boolean };
  /**
   * #1411 (ADR-0171): the team Room's welcome of the requester, by its lead agent. Under the lock, the Room must still
   * welcome new members, the agent still lead it and be in it, the person not be welcomed yet, and the workspace have
   * the credits its admission reserves; otherwise nothing is written, not even a line. The mark is written with the run.
   */
  welcome?: { firstTask: string | null };
};

/** #1411 (ADR-0171): why a welcome was not written under the Room's lock. */
export type WelcomeRefusal = {
  code: "not_a_team_room" | "switched_off" | "no_lead" | "already_welcomed" | "no_credits";
};

/** The queued event of the agent's run, and the steps that write the run row with it under the Room's lock. */
export function queuedRun(
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  auth: AuthContext,
  input: QueueInput,
  agentId: string,
) {
  const now = deps.clock.now();
  const runId = uuidv7(now);
  const event: NewRoomEvent = {
    roomId: input.roomId,
    eventId: queuedEventId(input.roomId, input.triggerSeq, agentId),
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId, agentId, status: "queued", triggerSeq: input.triggerSeq },
  };
  let kind: RoomKind;
  let conversationAgentId: string | undefined;
  const admission: { refused?: { seq: number; reason: RunRefusal } | undefined } = {};
  const steps = {
    // Asked by a message of the person, who may still write in the Room when the run is written (ADR-0030).
    // #440: nor while the Room is archived: an archive between the message and this queues nothing, so every run of an
    // archived Room was stopped by its archive. A run comes into the Room as a person or an agent does (#439).
    authorize: async (tx: Tx) => {
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
      if (!access.ok) return access;
      // Stryker disable next-line ObjectLiteral: queueRuns and queueRunsIn only compare the code to event_id_conflict and answer [] for any other refusal, so err({}) writes and returns the same.
      if (!canPostMessage(auth, access.value)) return err({ code: "not_room_admin" as const });
      kind = access.value.kind;
      conversationAgentId = access.value.conversationAgentId;
      // Stryker disable next-line ObjectLiteral: queueRuns and queueRunsIn only compare the code to event_id_conflict and answer [] for any other refusal, so err({}) writes and returns the same.
      if (access.value.archived) return err({ code: "room_archived" as const });
      if (input.chatTurn !== undefined) return admitChatTurn(tx, auth, input, agentId, input.chatTurn);
      if (input.welcome !== undefined) return admitWelcome(tx, deps, auth, input, { runId, agentId });
      return ok(undefined);
    },
    change: async (tx: Tx) => {
      const agent = await findAgentRecord(tx, auth, agentId);
      // appendEvent runs change only after authorize succeeds, under the same Room lock.
      // ADR-0169: in a personal conversation, only the agent it was opened with is "in the Room".
      const inRoom = kind !== "personal" || conversationAgentId === agentId;
      // #1411: a welcome's lead was found in the Room under this lock, and its credits are already reserved.
      if (input.welcome !== undefined && (!agent || !canAgentAnswer(auth, { kind, origin: agent.origin, inRoom })))
        throw new Error("The lead agent of a welcome cannot answer in its Room");
      if (!agent || !canAgentAnswer(auth, { kind, origin: agent.origin, inRoom }))
        // Stryker disable next-line ObjectLiteral: queueRuns and queueRunsIn only compare the code to event_id_conflict and answer [] for any other refusal, so err({}) writes and returns the same.
        return err({ code: "agent_not_found" as const });
      const inserted = await insertQueuedRun(tx, auth, {
        id: runId,
        roomId: input.roomId,
        agentId,
        agentVersionId: agent.current.id,
        triggerSeq: input.triggerSeq,
        createdAt: now,
      });
      // The run and its queued event are written together, so a run without the event cannot exist.
      if (!inserted) throw new Error("A run exists for this message and agent without its queued event");
      if (input.welcome !== undefined) {
        const marked = await insertRunWelcome(tx, auth, {
          id: uuidv7(now),
          roomId: input.roomId,
          userId: auth.userId,
          runId,
          firstTask: input.welcome.firstTask,
          createdAt: now,
        });
        // Checked under this same lock in `authorize`: only another welcome of the Room writes a mark.
        if (!marked) throw new Error("A person was welcomed into the Room while its lock was held");
      }
      return ok(undefined);
    },
    // ADR-0151: admitted with its reservation of credits, or refused, after its queued event and under the same lock.
    // #1411 (ADR-0171): a welcome was admitted, and its credits reserved, in `authorize`, before anything was written.
    after: async (tx: Tx) => {
      if (input.welcome !== undefined) return;
      admission.refused = await admitQueuedRunIn(tx, deps, auth, {
        runId,
        roomId: input.roomId,
        agentId,
        triggerSeq: input.triggerSeq,
        requestedBy: auth.userId,
      });
    },
  };
  return { event, steps, admission };
}

/** #1328: under the Room's lock, whether a run of the chat's turn may still be queued for the agent. */
async function admitChatTurn(
  tx: Tx,
  auth: AuthContext,
  input: QueueInput,
  agentId: string,
  { maxQueued, uncalled }: { maxQueued: number; uncalled: boolean },
) {
  if (uncalled && (await findRoomTurnFacts(tx, auth, input.roomId))?.turnTaking !== "natural") {
    return err({ code: "called_only" as const });
  }
  if (!(await listRoomAgentIds(tx, auth, input.roomId)).includes(agentId))
    return err({ code: "agent_not_found" as const });
  const queued = (await countQueuedRuns(tx, auth, input.roomId, [agentId])).get(agentId) ?? 0;
  return queued >= maxQueued ? err({ code: "agent_queue_full" as const }) : ok(undefined);
}

/**
 * #1411 (ADR-0171): under the Room's lock, whether the welcome of the requester by `agentId` may still be written, and
 * its admission (ADR-0151): the credits reserved under the run's id, or the refusal, before the run, its event or the
 * mark exist, so a refusal (a held plan, the agent's cap, too few credits) writes nothing at all, not even a line.
 */
async function admitWelcome(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  auth: AuthContext,
  input: QueueInput,
  { runId, agentId }: { runId: string; agentId: string },
) {
  const facts = await findRoomWelcomeFacts(tx, auth, input.roomId);
  if ((facts?.teamTemplate ?? null) === null) return err<WelcomeRefusal>({ code: "not_a_team_room" });
  if (!facts?.welcomeNewMembers) return err<WelcomeRefusal>({ code: "switched_off" });
  if (facts.leadAgentId !== agentId || !(await listRoomAgentIds(tx, auth, input.roomId)).includes(agentId))
    return err<WelcomeRefusal>({ code: "no_lead" });
  // The agent's row is held by the welcome before the Room's lock, so an archive commits before or after this read.
  if ((await findAgentRecord(tx, auth, agentId))?.status !== "active") return err<WelcomeRefusal>({ code: "no_lead" });
  if (await isWelcomed(tx, auth, input.roomId, auth.userId)) return err<WelcomeRefusal>({ code: "already_welcomed" });
  // An entry already answered (a resend, or one naming someone else) holds its run: nothing is reserved for another.
  if (await hasRunForTrigger(tx, auth, input.roomId, input.triggerSeq))
    return err<WelcomeRefusal>({ code: "already_welcomed" });
  if ((await admitRunIn(tx, deps, auth, { runId, agentId })) !== null)
    return err<WelcomeRefusal>({ code: "no_credits" });
  return ok(undefined);
}

/** ADR-0014: ids and state only. The source of the counter of runs created. */
export function logRunCreated(logger: Logger, roomId: string, run: QueuedRun): void {
  logger.info("run created", {
    runId: toPublicId("run", run.runId),
    roomId: toPublicId("room", roomId),
    agentId: toPublicId("agent", run.agentId),
    status: "queued",
  });
  // ADR-0151: refused at its admission in the same transaction.
  if (run.refused !== undefined) logRunRefused(logger, { ...run, roomId }, run.refused.reason);
}

/**
 * Asks each agent for a run answering the message at `triggerSeq` (#18, item 1): the run row, queued, with the
 * agent's version of now, and `run.state_changed` queued in the Room's log, in one transaction under the Room's
 * lock. The same message and agent again returns the run already there (`created: false`), also when two calls
 * race. An agent that is not in the workspace gets no run.
 */
export async function queueRuns(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "billing">,
  auth: AuthContext,
  input: QueueInput,
): Promise<QueuedRun[]> {
  const queued: QueuedRun[] = [];
  for (const agentId of input.agentIds) {
    const { event: queuedEvent, steps, admission } = queuedRun(deps, auth, input, agentId);
    const outcome = await appendEvent<
      | { code: "agent_not_found" | "not_room_admin" | "room_archived" | "called_only" | "agent_queue_full" }
      | WelcomeRefusal
      | RoomNotFound
    >(deps, auth, queuedEvent, steps);
    // The event id comes from the run's own key (message and agent): another event cannot hold it.
    if (!outcome.ok && outcome.error.code === "event_id_conflict") throw new Error("A run's queued event id is taken");
    if (!outcome.ok) continue;
    const { event, resent } = outcome.value;
    if (event.type !== "run.state_changed") throw new Error("The queued event of a run has another type");
    // A run asked for before may have moved on since; its state is read back for the caller.
    const status = resent ? ((await findRun(deps.db, auth, event.payload.runId))?.status ?? "queued") : "queued";
    const { refused } = admission;
    const run: QueuedRun = {
      runId: event.payload.runId,
      agentId,
      created: !resent,
      status: refused === undefined ? status : "limit_reached",
      refused,
    };
    queued.push(run);
    if (!resent) logRunCreated(deps.logger, input.roomId, run);
    if (refused !== undefined) await announceRoomEvent(deps, { roomId: input.roomId, seq: refused.seq });
  }
  return queued;
}

/**
 * #383: `queueRuns` inside the transaction of the message at `triggerSeq`, under the lock it already holds, so the
 * runs commit with the message, and the requests waiting for an agent counted in that transaction are exact. The
 * message is new, so each run is too. The caller announces each event (`seq`) and logs each run after the commit.
 */
export async function queueRunsIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  auth: AuthContext,
  input: QueueInput,
): Promise<Array<QueuedRun & { seq: number }>> {
  const queued: Array<QueuedRun & { seq: number }> = [];
  for (const agentId of input.agentIds) {
    const { event: queuedEvent, steps, admission } = queuedRun(deps, auth, input, agentId);
    const outcome = await appendEventIn<
      | { code: "agent_not_found" | "not_room_admin" | "room_archived" | "called_only" | "agent_queue_full" }
      | WelcomeRefusal
      | RoomNotFound
    >(tx, deps, auth, queuedEvent, steps);
    if (!outcome.ok && outcome.error.code === "event_id_conflict") throw new Error("A run's queued event id is taken");
    if (!outcome.ok) continue;
    const { event, resent } = outcome.value;
    if (event.type !== "run.state_changed" || resent) throw new Error("The queued event of a new message's run exists");
    const { refused } = admission;
    const status = refused === undefined ? "queued" : "limit_reached";
    queued.push({ runId: event.payload.runId, agentId, created: true, status, seq: event.seq, refused });
  }
  return queued;
}
