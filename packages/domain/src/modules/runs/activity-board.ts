import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { findEventSeqs, findEventsBySeqs } from "../rooms/index.ts";
import { queuedEventId, retryEventId } from "./run-event-id.ts";
import { findUnfinishedRoomRuns, type RunRecord } from "./runs.repo.ts";

// #385 (E7 of epic #4): the Room's activity board, the runs of the Room not finished, which every generation reads in
// its context (G1, origin `room`), and the order the runs were asked for, which decides whom a run may wait for.

/** A run of the board, with `order`: the seq of its queued event, where the Room's log put its request. */
export type BoardRun = RunRecord & { order: number };

/** The id of the run's queued event: of its message and agent, or, for a run "Try again" launched, of the one it repeats. */
const requestEventId = (run: Pick<RunRecord, "roomId" | "triggerSeq" | "agentId" | "retryOf">) =>
  run.retryOf === null ? queuedEventId(run.roomId, run.triggerSeq, run.agentId) : retryEventId(run.retryOf);

/**
 * The order each of `runs` was asked for in the Room: the seq of its queued event. Runs of one message are queued in the
 * order of its mentions (`queueRunsIn`), so the agent mentioned first was asked first. A run and its queued event are
 * written together; one written without it (by hand, as the smoke of the images seeds one) has no order and is left
 * out, so it is neither on a board nor waited for, and it never fails the generation of another run.
 */
export async function requestOrders(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  runs: Array<Pick<RunRecord, "id" | "roomId" | "triggerSeq" | "agentId" | "retryOf">>,
): Promise<Map<string, number>> {
  const seqs = await findEventSeqs(db, auth, roomId, runs.map(requestEventId));
  return new Map(
    runs.flatMap((run) => {
      const seq = seqs.get(requestEventId(run));
      return seq === undefined ? [] : [[run.id, seq] as const];
    }),
  );
}

/** The runs of the Room not finished, in the order they were asked for. */
export async function readActivityBoard(db: Db | Tx, auth: AuthContext, roomId: string): Promise<BoardRun[]> {
  const runs = await findUnfinishedRoomRuns(db, auth, roomId);
  const orders = await requestOrders(db, auth, roomId, runs);
  return runs
    .flatMap((run) => {
      const order = orders.get(run.id);
      return order === undefined ? [] : [{ ...run, order }];
    })
    .sort((a, b) => a.order - b.order);
}

/**
 * The board as the run `self` reads it, before its agent's instructions; none when no other run of the Room is open.
 * Each run by its public id, the one `wait_for_run` takes, its agent, its state, who asked it and where its request is
 * in the history (in the same message, or when it was written, `stamp`); never the request's text, which the history
 * holds for the ones before this run's.
 */
export async function activityBoardSection(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  self: RunRecord,
  stamp: (at: Date) => string,
): Promise<string | null> {
  const board = await readActivityBoard(deps.db, auth, self.roomId);
  // A run off its own board (no queued event) cannot tell which runs were asked before it.
  const own = board.find((run) => run.id === self.id)?.order;
  if (own === undefined || board.length < 2) return null;
  const agents = await findAgentSummaries(deps.db, auth, [...new Set(board.map((run) => run.agentId))]);
  const people = await findPeopleNamesEverInWorkspace(deps.db, auth, [...new Set(board.map((run) => run.requestedBy))]);
  const requests = new Map(
    (await findEventsBySeqs(deps.db, auth, self.roomId, [...new Set(board.map((run) => run.triggerSeq))])).map(
      (event) => [event.seq, event.createdAt],
    ),
  );
  const lines = board.map((run) => {
    const head = `- ${toPublicId("run", run.id)}: ${agents.get(run.agentId)?.name ?? "An agent"}, ${run.status}`;
    if (run.id === self.id) return `${head}; this is you.`;
    const who = people.get(run.requestedBy) ?? "Someone";
    const at = requests.get(run.triggerSeq);
    const where =
      run.triggerSeq === self.triggerSeq
        ? "in the same message as you"
        : at === undefined
          ? "in another message"
          : `at ${stamp(at)}`;
    return `${head}; asked by ${who} ${where}, ${run.order < own ? "before" : "after"} you.`;
  });
  return [
    "Activity board of this Room: the runs of agents not finished now, in the order they were asked for.",
    ...lines,
  ].join("\n");
}
