import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canEditRoutine } from "../policy/index.ts";
import { findRoomNames } from "../rooms/index.ts";
import { findRunsOfRequests, type RunStatusValue } from "../runs/index.ts";
import { type FiringRecord, listFiringRecords, type RoutineRecord } from "./routines.repo.ts";

/** ADR-0123: after this many failed firings in a row, a Routine pauses itself (as `ROUTINE_MAX_CONSECUTIVE_FAILURES`). */
export const MAX_CONSECUTIVE_FAILURES = 3;

/** How many of a Routine's last firings are read to count its failures in a row and to show its history. */
const FIRINGS_READ = 20;

export type FiringView = FiringRecord & { run: { id: string; status: RunStatusValue } | null };

export type RoutineView = RoutineRecord & {
  agentName: string;
  roomName: string;
  createdByName: string;
  consecutiveFailures: number;
  nextRunAt: Date | null;
  lastFiring: FiringView | null;
  canEdit: boolean;
};

/** A firing failed when nothing was sent, or when the run it asked for ended without a reply (failed or at a limit). */
const failed = (firing: FiringView) =>
  firing.status === "refused" || firing.run?.status === "failed" || firing.run?.status === "limit_reached";

/** ADR-0151: why a scheduled firing was skipped: the workspace was out of credits. */
export const OUT_OF_CREDITS = "out_of_credits";

/** #1349 (ADR-0152): why a scheduled firing was skipped: the workspace's plan was held. */
export const PLAN_HELD = "plan_held";

/** #1370 (ADR-0165): why an automatic firing was skipped: the workspace spent fast, and an Owner has not resumed it. */
export const SPEND_PAUSED = "spend_paused";

/** Skipped for billing, which the Routine cannot fix: not a failure toward its pause (ADR-0151). */
const SKIPPED_FOR_BILLING: readonly (string | null)[] = [OUT_OF_CREDITS, PLAN_HELD, SPEND_PAUSED];

/** The failed firings in a row, from the newest: a firing that succeeded, or whose run is still going, ends the count. */
function countConsecutiveFailures(newestFirst: FiringView[]): number {
  const index = newestFirst.findIndex((firing) => !failed(firing));
  return index < 0 ? newestFirst.length : index;
}

/** The firings with the run each asked for, as they are now. */
async function withRuns(
  db: Db | Tx,
  scope: WorkspaceScope,
  routine: Pick<RoutineRecord, "roomId" | "agentId">,
  firings: FiringRecord[],
): Promise<FiringView[]> {
  const requests = firings.flatMap((firing) =>
    firing.roomSeq === null ? [] : [{ roomId: routine.roomId, triggerSeq: firing.roomSeq, agentId: routine.agentId }],
  );
  const runs = await findRunsOfRequests(db, scope, requests);
  return firings.map((firing) => ({
    ...firing,
    run: firing.roomSeq === null ? null : (runs.get(`${routine.roomId}:${firing.roomSeq}`) ?? null),
  }));
}

/**
 * The Routine's failures in a row, counted among the firings since a person last resumed it: resuming gives it a
 * fresh start.
 */
export function failuresOf(routine: Pick<RoutineRecord, "resumedAt">, newestFirst: FiringView[]): number {
  const { resumedAt } = routine;
  const since = resumedAt === null ? newestFirst : newestFirst.filter((firing) => firing.createdAt >= resumedAt);
  // ADR-0151: a firing skipped for lack of credits (#1349: or a held plan) is no failure of the Routine's.
  return countConsecutiveFailures(since.filter((firing) => !SKIPPED_FOR_BILLING.includes(firing.reason)));
}

/** The Routine's last firings, newest first, with their runs. */
export async function recentFirings(
  db: Db | Tx,
  scope: WorkspaceScope,
  routine: RoutineRecord,
  limit = FIRINGS_READ,
): Promise<FiringView[]> {
  return withRuns(db, scope, routine, await listFiringRecords(db, scope, routine.id, limit));
}

/** What the caller is shown of each Routine: names, its failures in a row, its last firing and its next. */
export async function toRoutineViews(
  deps: Pick<Deps, "db" | "routineScheduler">,
  auth: AuthContext,
  routines: RoutineRecord[],
): Promise<RoutineView[]> {
  if (routines.length === 0) return [];
  const agents = await findAgentSummaries(deps.db, auth, [...new Set(routines.map((routine) => routine.agentId))]);
  const rooms = await findRoomNames(deps.db, auth, [...new Set(routines.map((routine) => routine.roomId))]);
  const people = await findPeopleNamesEverInWorkspace(deps.db, auth, [
    ...new Set(routines.map((routine) => routine.createdBy)),
  ]);
  const scheduled = routines.filter((routine) => routine.trigger.type === "schedule" && routine.status === "active");
  const next = await deps.routineScheduler.nextRunTimes(scheduled.map((routine) => routine.id));
  const views: RoutineView[] = [];
  for (const routine of routines) {
    const firings = await recentFirings(deps.db, auth, routine);
    views.push({
      ...routine,
      agentName: agents.get(routine.agentId)?.name ?? "",
      roomName: rooms.get(routine.roomId) ?? "",
      createdByName: people.get(routine.createdBy) ?? "",
      consecutiveFailures: failuresOf(routine, firings),
      nextRunAt: next.get(routine.id) ?? null,
      lastFiring: firings[0] ?? null,
      canEdit: canEditRoutine(auth, routine),
    });
  }
  return views;
}
