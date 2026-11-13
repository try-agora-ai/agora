import type { RoutineSchedule, RoutineScheduler } from "../../ports/routine-scheduler.ts";

/** Temporal's Schedules faked: keeps each Routine's schedule as last saved, and fails the next save when told to. */
export class FakeRoutineScheduler implements RoutineScheduler {
  readonly schedules = new Map<string, RoutineSchedule>();
  /** The next firing each running schedule answers; the test sets it, as the real one computes it from the cron. */
  nextAt: Date | undefined = undefined;
  closed = false;
  private failure: Error | undefined;

  /** The next save rejects with `error`, as with Temporal out of reach. */
  failNext(error: Error): this {
    this.failure = error;
    return this;
  }

  async save(schedule: RoutineSchedule): Promise<void> {
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
    this.schedules.set(schedule.routineId, { ...schedule });
  }

  async remove(routineId: string): Promise<void> {
    this.schedules.delete(routineId);
  }

  async nextRunTimes(routineIds: string[]): Promise<Map<string, Date>> {
    const next = this.nextAt;
    if (!next) return new Map();
    return new Map(
      routineIds.flatMap((id) => {
        const schedule = this.schedules.get(id);
        return schedule && !schedule.paused ? [[id, next] as const] : [];
      }),
    );
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
