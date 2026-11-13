// ADR-0117: the clock of the Routines that fire on a schedule. The implementation is Temporal's Schedules; no type of
// its SDK appears here. The Postgres is the source of truth: the scheduler only says when, and each firing reads the
// Routine again before it sends anything.

export type RoutineSchedule = {
  routineId: string;
  workspaceId: string;
  /** Five fields: minute, hour, day of month, month, day of week. */
  cron: string;
  /** IANA time zone the cron is read in. */
  timezone: string;
  paused: boolean;
};

export type RoutineScheduler = {
  /** Creates the Routine's schedule, or replaces the one it has. Rejects when the scheduler could not be reached. */
  save(schedule: RoutineSchedule): Promise<void>;
  /** Deletes the Routine's schedule; one that does not exist is a success. */
  remove(routineId: string): Promise<void>;
  /**
   * The next firing of each Routine asked about whose schedule is running; one without a schedule, paused, or that
   * could not be asked is left out. Never rejects: the time is shown, not decided on.
   */
  nextRunTimes(routineIds: string[]): Promise<Map<string, Date>>;
  /** Ends the connection; for the shutdown of whoever holds the scheduler. */
  close(): Promise<void>;
};
