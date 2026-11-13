import {
  ROUTINE_FIRE_WORKFLOW,
  type RoutineFireRequest,
  RUN_TASK_QUEUE,
  routineFireWorkflowId,
  routineScheduleId,
} from "@agora/contracts";
import { ScheduleAlreadyRunning, ScheduleNotFoundError, ScheduleOverlapPolicy } from "@temporalio/client";
import type { RoutineSchedule, RoutineScheduler } from "../../ports/routine-scheduler.ts";
import { type TemporalOptions, temporalClient } from "./short-workflow.ts";

// ADR-0117: each Routine on a schedule is one Temporal Schedule, which starts `routineFireWorkflow` with ids only. The
// workflow reads the Routine from the Postgres, so a schedule that is late to learn of a change sends nothing wrong.

/**
 * The Routines' schedules on Temporal: created or replaced on `save`, deleted on `remove`. A firing missed while the
 * server was down is taken within a minute or skipped, and one that comes while the last still runs is skipped.
 */
export function createTemporalRoutineScheduler(options: TemporalOptions): RoutineScheduler {
  const client = temporalClient(options);
  const scheduleOf = (schedule: RoutineSchedule) => {
    const request: RoutineFireRequest = { routineId: schedule.routineId, workspaceId: schedule.workspaceId };
    return {
      spec: { cronExpressions: [schedule.cron], timezone: schedule.timezone },
      action: {
        type: "startWorkflow" as const,
        workflowType: ROUTINE_FIRE_WORKFLOW,
        workflowId: routineFireWorkflowId(schedule.routineId),
        taskQueue: RUN_TASK_QUEUE,
        args: [request],
      },
      policies: { overlap: ScheduleOverlapPolicy.SKIP, catchupWindow: "1 minute" as const },
    };
  };
  return {
    async save(schedule) {
      const options = scheduleOf(schedule);
      try {
        await client.schedule.create({
          scheduleId: routineScheduleId(schedule.routineId),
          ...options,
          state: { paused: schedule.paused },
        });
      } catch (error) {
        if (!(error instanceof ScheduleAlreadyRunning)) throw error;
        await client.schedule
          .getHandle(routineScheduleId(schedule.routineId))
          .update((previous) => ({ ...previous, ...options, state: { ...previous.state, paused: schedule.paused } }));
      }
    },
    async remove(routineId) {
      try {
        await client.schedule.getHandle(routineScheduleId(routineId)).delete();
      } catch (error) {
        if (!(error instanceof ScheduleNotFoundError)) throw error;
      }
    },
    async nextRunTimes(routineIds) {
      const found = await Promise.all(
        routineIds.map(async (routineId) => {
          try {
            const described = await client.schedule.getHandle(routineScheduleId(routineId)).describe();
            const next = described.state.paused ? undefined : described.info.nextActionTimes[0];
            return next ? [[routineId, next] as const] : [];
          } catch {
            // Shown, not decided on: a schedule that could not be asked shows no time.
            return [];
          }
        }),
      );
      return new Map(found.flat());
    },
    close: () => client.connection.close(),
  };
}
