import type { RunRequest } from "@agora/contracts";

// Starting a run's durable execution (#18). The implementation is the Temporal client; no type of its SDK appears
// here.

export type RunLauncher = {
  /**
   * Puts the run in its agent's queue in the Room, which starts it (ADR-0034). Launching a run already launched,
   * even one already finished, is a success that runs nothing again. Rejects when the launch could not be made.
   */
  launch(request: RunRequest): Promise<void>;
  /**
   * Whether the run's workflow exists, started or finished: false for a run whose launch was lost, or has not
   * reached the run yet. Rejects when it could not be asked.
   */
  isLaunched(runId: string): Promise<boolean>;
  /** Ends the connection; for the shutdown of whoever holds the launcher. */
  close(): Promise<void>;
};
