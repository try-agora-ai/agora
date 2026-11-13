import type { Deps } from "../../deps.ts";
import { saveSchedule } from "./create-routine.ts";
import { dangerouslyListScheduledRoutines } from "./routines.repo.ts";

/**
 * ADR-0123: the Run Worker's sweep puts every Routine's schedule back as the Postgres has it: the safe path of a save
 * the API could not make, as the relaunch of runs is for their launch (ADR-0034). Saving is idempotent.
 */
export async function syncRoutineSchedules(deps: Pick<Deps, "db" | "logger" | "routineScheduler">): Promise<number> {
  const routines = await dangerouslyListScheduledRoutines(deps.db);
  for (const routine of routines) await saveSchedule(deps, routine);
  return routines.length;
}
