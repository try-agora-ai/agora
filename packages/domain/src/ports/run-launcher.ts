import type { RunRequest } from "@agora/contracts";

// Starting a run's durable execution (#18). The implementation is the Temporal client; no type of its SDK appears
// here.

export type RunLauncher = {
  /**
   * Puts the run in its agent's queue, which starts it (ADR-0032). Launching a run already launched, even one
   * already finished, is a success that runs nothing again.
   */
  launch(request: RunRequest): Promise<void>;
};
