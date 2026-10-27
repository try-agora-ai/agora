import type { RunRequest } from "@agora/contracts";

// Starting a run's durable execution (#18). The implementation is the Temporal client; no type of its SDK appears
// here.

export type RunLauncher = {
  /**
   * Puts the run in its Room's schedule, which starts it when its agent and the Room have room (ADR-0034, ADR-0066).
   * Launching a run already launched, even one already finished, is a success that runs nothing again. Rejects when
   * the launch could not be made.
   */
  launch(request: RunRequest): Promise<void>;
  /**
   * Whether the run's workflow exists, started or finished, or its Room's schedule holds it, waiting its turn (#383):
   * false for a run whose launch was lost, or has not reached the schedule yet. Rejects when it could not be asked.
   */
  isLaunched(run: { runId: string; roomId: string }): Promise<boolean>;
  /**
   * #386: tells the run's workflow that `approvalId`, which it waits for, was decided; the run reads the decision from
   * the Postgres. A run that ended, or no longer waits for it, ignores it. Rejects when it could not be told.
   */
  tellDecision(decision: { runId: string; approvalId: string }): Promise<void>;
  /**
   * #387: tells the run's workflow that a person stopped it; the run reads who from the Postgres. A run that ended
   * ignores it. Rejects when it could not be told.
   */
  tellStop(run: { runId: string }): Promise<void>;
  /** Ends the connection; for the shutdown of whoever holds the launcher. */
  close(): Promise<void>;
};
