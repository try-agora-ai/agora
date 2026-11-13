import type { RoutineFireRequest } from "@agora/contracts";
import { type Deps, fireRoutine } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/** ADR-0117: what a Routine's schedule asks of the Run Worker at each firing. */
export type RoutineActivities = {
  /**
   * Sends the Routine's request, once per firing (`firingKey`, the workflow's id, which carries the scheduled time):
   * a retry finds the firing it made. Answers the outcome's status; a paused or deleted Routine sends nothing.
   */
  fireScheduledRoutine(request: RoutineFireRequest & { firingKey: string }): Promise<string>;
};

export type RoutineActivityDeps = ActivityDeps & Pick<Deps, "routineScheduler" | "agentRequestCaps" | "modelProviders">;

export function createRoutineActivities(deps: RoutineActivityDeps): RoutineActivities {
  return {
    async fireScheduledRoutine({ routineId, workspaceId, firingKey }) {
      const fired = await fireRoutine(
        deps,
        { workspaceId },
        { routineId, trigger: "schedule", dedupeKey: `schedule:${firingKey}` },
      );
      return fired.ok ? fired.value.firing.status : fired.error.code;
    },
  };
}
