import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import {
  isRunFailure,
  isRunLimit,
  type RoomNotFound,
  type RunFailure,
  type RunLimit,
  requireRoomAccess,
} from "../rooms/index.ts";
import { findUndismissedRuns } from "./runs.repo.ts";

/**
 * A run whose line the Room shows: it stopped at a limit or failed (#20), or was cancelled before writing anything
 * (#37), and nobody dismissed it.
 */
export type RunNeedingAttention = {
  runId: string;
  agentId: string;
  triggerSeq: number;
  requestedBy: string;
} & (
  | { status: "limit_reached"; reason: RunLimit }
  | { status: "failed"; reason: RunFailure }
  | { status: "cancelled"; reason: "nothing_posted" }
);

/**
 * The runs of the Room that stopped, failed or were cancelled with nothing written (#37), and whose line nobody
 * dismissed yet, for whoever reads the Room (#20):
 * the line stays until dismissed, also for who opens the Room after the run ended. The order they were asked in.
 */
export async function listRunsNeedingAttention(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string },
): Promise<Result<RunNeedingAttention[], RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const runs = await findUndismissedRuns(deps.db, auth, input.roomId);
  return ok(
    runs.map((run) => {
      const base = { runId: run.id, agentId: run.agentId, triggerSeq: run.triggerSeq, requestedBy: run.requestedBy };
      // The check constraints give each of these statuses one of its own reasons.
      if (run.status === "limit_reached" && isRunLimit(run.outcome)) {
        return { ...base, status: run.status, reason: run.outcome };
      }
      if (run.status === "failed" && isRunFailure(run.outcome))
        return { ...base, status: run.status, reason: run.outcome };
      if (run.status === "cancelled" && run.outcome === "nothing_posted") {
        return { ...base, status: run.status, reason: run.outcome };
      }
      throw new Error(`A run that needs attention is ${run.status} with ${run.outcome}`);
    }),
  );
}
