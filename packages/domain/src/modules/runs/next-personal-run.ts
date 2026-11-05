import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { errorFields } from "../../platform/logger.ts";
import { isAgoraAgent } from "../agents/index.ts";
import { announceRoomEvent, findLastPersonMessageSeq } from "../rooms/index.ts";
import { logRunCreated, type QueuedRun, queueRunsIn } from "./queue-runs.ts";
import { findLatestTriggerSeq, findQueuedRunsOfRoom } from "./runs.repo.ts";

type EndedRun = { id: string; roomId: string; agentId: string };

/**
 * ADR-0097: the end of a personal run asks one run for every message still waiting, in the transaction that writes the
 * end, under the Room's lock (ADR-0010): a message either came before this and waits, or comes after the commit and
 * finds no run at work. A message waits when it is past the last one a run answers.
 */
export async function queueNextPersonalRun(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger">,
  auth: AuthContext,
  ended: EndedRun,
): Promise<Array<QueuedRun & { seq: number }>> {
  if (!(await isAgoraAgent(tx, auth, ended.agentId))) return [];
  const last = await findLastPersonMessageSeq(tx, auth, ended.roomId);
  if (last === undefined || last <= (await findLatestTriggerSeq(tx, auth, ended.roomId))) return [];
  return queueRunsIn(tx, deps, auth, { roomId: ended.roomId, triggerSeq: last, agentIds: [ended.agentId] });
}

/** After the commit: the Room hears of the runs `queueNextPersonalRun` asked for, and the log counts them. */
export async function announceNextPersonalRun(
  deps: Pick<Deps, "redis" | "logger">,
  roomId: string,
  queued: Array<QueuedRun & { seq: number }>,
): Promise<void> {
  for (const run of queued) {
    logRunCreated(deps.logger, roomId, run);
    await announceRoomEvent(deps, { roomId, seq: run.seq });
  }
}

/**
 * ADR-0097, ADR-0034: launches the conversation's queued run. A repeated activity comes here too, so a launch lost after
 * the commit is made again; launching twice runs nothing twice, and the worker's sweep remains for what is lost here.
 */
export async function launchQueuedPersonalRun(
  deps: Pick<Deps, "db" | "logger" | "runLauncher">,
  auth: AuthContext,
  ended: EndedRun,
): Promise<void> {
  if (!(await isAgoraAgent(deps.db, auth, ended.agentId))) return;
  for (const run of await findQueuedRunsOfRoom(deps.db, auth, ended.roomId)) {
    try {
      await deps.runLauncher.launch({
        runId: run.id,
        roomId: run.roomId,
        agentId: run.agentId,
        workspaceId: auth.workspaceId,
        requestedBy: run.requestedBy,
        role: auth.role,
        ...(run.retryOf !== null && { retryOf: run.retryOf }),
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
