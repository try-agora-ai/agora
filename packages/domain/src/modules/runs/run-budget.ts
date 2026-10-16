import type { AgentUsage } from "../../ports/agent-runtime.ts";
import type { RunLimit } from "../rooms/index.ts";

/**
 * A run's limits (#20): starting values in the worker's configuration, to calibrate. Cost is a whole number of
 * millionths of a dollar here and in `RunSpent` (ADR-0036): summed in dollars, 25 calls of US$ 0.20 come to
 * 5.000000000000002 and pass a ceiling of US$ 5 they spent exactly.
 */
export type RunLimits = { maxSteps: number; maxActiveMs: number; maxCostMicroUsd: number };

/**
 * What a run has spent, summed across every attempt of its model's turn (#20): the calls to the model (steps), the
 * time of active work and the cost. A retry starts from it, so a run that keeps failing still meets its limits.
 */
export type RunSpent = { steps: number; activeMs: number; costMicroUsd: number };

/** Dollars, as the configuration and the provider give them, in whole millionths of a dollar, the nearest one. */
export const toMicroUsd = (usd: number): number => Math.round(usd * 1_000_000);

/** The limit `spent` has reached, checked before each call to the model: the steps first, then time, then cost. */
export function reachedLimit(spent: RunSpent, limits: RunLimits): RunLimit | null {
  if (spent.steps >= limits.maxSteps) return "step_limit";
  if (spent.activeMs >= limits.maxActiveMs) return "active_time_limit";
  if (spent.costMicroUsd >= limits.maxCostMicroUsd) return "cost_limit";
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
  if (spent.costMicroUsd > limits.maxCostMicroUsd) return "cost_limit";
  return null;
}

/**
 * `spent` after one more call to the model, which cost `usage`. Each call's cost is rounded on its own, so the sum
 * misses the provider's by at most half a millionth of a dollar per call.
 */
export const afterModelCall = (spent: RunSpent, usage: Pick<AgentUsage, "costUsd">): RunSpent => ({
  ...spent,
  steps: spent.steps + 1,
  costMicroUsd: spent.costMicroUsd + toMicroUsd(usage.costUsd),
});

/** `spent` with `ms` more of active work; a clock that went back adds nothing. */
export const afterWork = (spent: RunSpent, ms: number): RunSpent => ({
  ...spent,
  activeMs: spent.activeMs + Math.max(ms, 0),
});
