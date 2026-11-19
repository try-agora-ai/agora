import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { nameBasedUuid, uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canSteerRun, type RoomAccessFacts, type RoomKind } from "../policy/index.ts";
import { appendEvent } from "../rooms/index.ts";
import { logRunCreated, queueRunsIn } from "./queue-runs.ts";
import { steerLines } from "./run-context.ts";
import {
  findQueuedFallbackRuns,
  findSteerableRun,
  findUnreadSteers,
  insertSteer,
  markSteersFallenBack,
  markSteersRead,
} from "./run-steer.repo.ts";
import { findRun } from "./runs.repo.ts";

/** ADR-0122: the receipt of the steers a run read at one step, one per run and first message read then. */
const messagesReadEventId = (runId: string, firstSeq: number): string =>
  nameBasedUuid(`run.messages_read:${runId}:${firstSeq}`);

/**
 * ADR-0122: in the transaction of the message at `messageSeq`, under the Room's lock: each agent it calls that has a
 * run working in the Room, not stopped, gets the message as a steer of that run instead of a run of its own. The
 * agents left are queued as before (ADR-0066). Nothing is steered in a personal conversation nor by who may not.
 */
export async function steerRunsIn(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  input: { roomId: string; messageSeq: number; agentIds: string[]; facts: RoomAccessFacts & { kind: RoomKind } },
): Promise<{ steered: Array<{ runId: string; agentId: string }>; rest: string[] }> {
  if (!canSteerRun(input.facts)) return { steered: [], rest: input.agentIds };
  const steered: Array<{ runId: string; agentId: string }> = [];
  const rest: string[] = [];
  for (const agentId of input.agentIds) {
    const working = await findSteerableRun(tx, auth, input.roomId, agentId);
    if (!working) {
      rest.push(agentId);
      continue;
    }
    const now = deps.clock.now();
    await insertSteer(tx, auth, {
      id: uuidv7(now),
      roomId: input.roomId,
      runId: working.id,
      messageSeq: input.messageSeq,
      createdAt: now,
    });
    steered.push({ runId: working.id, agentId });
  }
  return { steered, rest };
}

/**
 * ADR-0122: at a safe point of its work, between two calls to the model, the run reads the steers it has not read: they
 * are marked read and `run.messages_read` enters the Room's log, in one transaction under the Room's lock, only while
 * the run still works and nobody stopped it. Answers what the model is told of each, in the Room's order; nothing
 * when there is none, or when the run ended or was stopped meanwhile, in which case its end queues them.
 */
export async function takeRunSteering(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string },
): Promise<string[]> {
  // Most steps find none: a read without the lock.
  const unread = await findUnreadSteers(deps.db, auth, input.runId);
  const first = unread[0];
  if (first === undefined) return [];
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return [];
  const seqs = unread.map((steer) => steer.messageSeq);
  let read: number[] = [];
  const payload = { runId: run.id, agentId: run.agentId, messageSeqs: seqs };
  const written = await appendEvent<{ code: "nothing_to_read" }>(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: messagesReadEventId(run.id, first.messageSeq),
      type: "run.messages_read",
      author: { type: "system" },
      payload,
    },
    {
      // The system writes what the run it already accepted did (ADR-0030).
      authorize: async () => ok(undefined),
      change: async (tx) => {
        const current = await findRun(tx, auth, run.id);
        if (current?.status !== "working" || current.stoppedBy !== null) return err({ code: "nothing_to_read" });
        read = await markSteersRead(tx, auth, { runId: run.id, seqs, at: deps.clock.now() });
        if (read.length === 0) return err({ code: "nothing_to_read" });
        // The event says what moved: another attempt may have read some of them first.
        payload.messageSeqs = read;
        return ok(undefined);
      },
    },
  );
  if (!written.ok) return [];
  if (written.value.resent) return [];
  // ADR-0014: ids and a count, never the messages.
  deps.logger.info("run read steers", {
    runId: toPublicId("run", run.id),
    roomId: toPublicId("room", run.roomId),
    agentId: toPublicId("agent", run.agentId),
    messages: read.length,
  });
  return steerLines(deps, auth, run, read);
}

/**
 * ADR-0122: in the transaction that ends the run, under the Room's lock, after its reply: the steers it never read
 * each get a run of their own, so no message is lost. One run for each person who wrote them, answering the last of
 * theirs, asked by them; the run reads the earlier ones as the Room's messages. A person who can no longer post in the
 * Room gets none, as a mention of theirs would not. The caller launches them after the commit
 * (`launchSteerFallbackRuns`).
 */
export async function queueUnreadSteersIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  auth: AuthContext,
  ended: { id: string; roomId: string; agentId: string },
): Promise<void> {
  const unread = await findUnreadSteers(tx, auth, ended.id);
  if (unread.length === 0) return;
  const byAuthor = new Map<string, number[]>();
  for (const steer of unread)
    byAuthor.set(steer.requestedBy, [...(byAuthor.get(steer.requestedBy) ?? []), steer.messageSeq]);
  for (const [userId, seqs] of byAuthor) {
    const role = await findActiveRole(tx, auth, userId);
    const triggerSeq = seqs.at(-1);
    if (role === null || triggerSeq === undefined) continue;
    const author: AuthContext = { userId, workspaceId: auth.workspaceId, role };
    const [queued] = await queueRunsIn(tx, deps, author, {
      roomId: ended.roomId,
      triggerSeq,
      agentIds: [ended.agentId],
    });
    if (!queued) continue;
    await markSteersFallenBack(tx, auth, { runId: ended.id, seqs, fallbackRunId: queued.runId });
    logRunCreated(deps.logger, ended.roomId, queued);
  }
}

/**
 * ADR-0122, ADR-0034: launches the runs the end of `runId` queued for its unread steers. A repeated step comes here
 * too; launching twice runs nothing twice, and the worker's sweep remains for a launch lost here.
 */
export async function launchSteerFallbackRuns(
  deps: Pick<Deps, "db" | "logger" | "runLauncher">,
  auth: AuthContext,
  runId: string,
): Promise<void> {
  for (const run of await findQueuedFallbackRuns(deps.db, auth, runId)) {
    try {
      const role = await findActiveRole(deps.db, auth, run.requestedBy);
      if (role === null) continue;
      await deps.runLauncher.launch({
        runId: run.id,
        roomId: run.roomId,
        agentId: run.agentId,
        workspaceId: auth.workspaceId,
        requestedBy: run.requestedBy,
        role,
      });
    } catch (error) {
      deps.logger.warn("run launch failed", {
        runId: toPublicId("run", run.id),
        roomId: toPublicId("room", run.roomId),
        ...errorFields(error),
      });
    }
  }
}
