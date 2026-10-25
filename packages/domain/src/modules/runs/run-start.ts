import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { countWorkingRuns, findRun } from "./runs.repo.ts";

/**
 * #383: what the metrics of the Room's schedule read when a run starts working: how long it waited since it was asked
 * for, and how many runs work in its Room now, itself included. Undefined for a run that is not in the workspace.
 */
export async function readRunStart(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  runId: string,
): Promise<{ waitedMs: number; activeInRoom: number } | undefined> {
  const found = await findRun(deps.db, auth, runId);
  if (!found) return undefined;
  return {
    waitedMs: Math.max(0, deps.clock.now().getTime() - found.createdAt.getTime()),
    activeInRoom: await countWorkingRuns(deps.db, auth, found.roomId),
  };
}
