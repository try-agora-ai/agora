import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoutineNotFound, requireRoutine } from "./manage-routine.ts";
import { type FiringView, type RoutineView, recentFirings, toRoutineViews } from "./routine-view.ts";
import { listRoutineRecords } from "./routines.repo.ts";

/**
 * ADR-0123: the Routines the caller manages (`canManageRoutine`): their own, and every one of the workspace for an
 * Owner. Only `agentId`'s when given, for the agent's page.
 */
export async function listRoutines(
  deps: Pick<Deps, "db" | "routineScheduler">,
  auth: AuthContext,
  filter: { agentId?: string | undefined } = {},
): Promise<RoutineView[]> {
  const records = await listRoutineRecords(deps.db, auth, {
    createdBy: auth.role === "owner" ? undefined : auth.userId,
    agentId: filter.agentId,
  });
  return toRoutineViews(deps, auth, records);
}

/** ADR-0123: the Routine's last firings, newest first, each with the run it asked for as it is now. */
export async function listRoutineFirings(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  routineId: string,
): Promise<Result<FiringView[], RoutineNotFound>> {
  const found = await requireRoutine(deps, auth, routineId);
  if (!found.ok) return found;
  return ok(await recentFirings(deps.db, auth, found.value, 50));
}
