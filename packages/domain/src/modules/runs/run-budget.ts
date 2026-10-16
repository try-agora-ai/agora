import type { AgentUsage } from "../../ports/agent-runtime.ts";
import type { RunLimit } from "../rooms/index.ts";

/** A run's limits (#20): starting values in the worker's configuration, to calibrate. */
export type RunLimits = { maxSteps: number; maxActiveMs: number; maxCostUsd: number };

/**
 * What a run has spent, summed across every attempt of its model's turn (#20): the calls to the model (steps), the
 * time of active work and the cost. A retry starts from it, so a run that keeps failing still meets its limits.
 */
export type RunSpent = { steps: number; activeMs: number; costUsd: number };

/** The limit `spent` has reached, checked before each call to the model: the steps first, then time, then cost. */
export function reachedLimit(spent: RunSpent, limits: RunLimits): RunLimit | null {
  if (spent.steps >= limits.maxSteps) return "step_limit";
  if (spent.activeMs >= limits.maxActiveMs) return "active_time_limit";
  if (spent.costUsd >= limits.maxCostUsd) return "cost_limit";
  return null;
}

/**
 * The limit `spent` has passed, checked when the agent finished (ADR-0036): the last call to the model can take the
 * run past its time or its cost, which no check before the call can see, and a reply bought past a limit is not
 * posted. Spending exactly up to a limit is within it, as the 64th step is.
 */
export function passedLimit(spent: RunSpent, limits: RunLimits): RunLimit | null {
  if (spent.steps > limits.maxSteps) return "step_limit";
  if (spent.activeMs > limits.maxActiveMs) return "active_time_limit";
  if (spent.costUsd > limits.maxCostUsd) return "cost_limit";
  return null;
}

/** `spent` after one more call to the model, which cost `usage`. */
export const afterModelCall = (spent: RunSpent, usage: Pick<AgentUsage, "costUsd">): RunSpent => ({
  ...spent,
  steps: spent.steps + 1,
  costUsd: spent.costUsd + usage.costUsd,
});

/** `spent` with `ms` more of active work; a clock that went back adds nothing. */
export const afterWork = (spent: RunSpent, ms: number): RunSpent => ({
  ...spent,
  activeMs: spent.activeMs + Math.max(ms, 0),
});
