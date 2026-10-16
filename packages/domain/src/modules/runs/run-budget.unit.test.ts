import { describe, expect, it } from "vitest";
import { afterModelCall, afterWork, passedLimit, reachedLimit } from "./run-budget.ts";

const limits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostUsd: 5 };

describe("a run's budget (#20)", () => {
  // fails if: a call to the model is not one step, or its cost is not added to what the run spent
  it("each call to the model adds one step and its cost", () => {
    const once = afterModelCall({ steps: 0, activeMs: 0, costUsd: 0 }, { costUsd: 0.25 });
    const twice = afterModelCall(once, { costUsd: 1.5 });

    expect(twice).toEqual({ steps: 2, activeMs: 0, costUsd: 1.75 });
  });

  // fails if: active work is not summed, or a clock that went back takes time away
  it("active work adds up, and a clock that went back adds nothing", () => {
    const worked = afterWork(afterWork({ steps: 3, activeMs: 1_000, costUsd: 0.5 }, 2_500), -400);

    expect(worked).toEqual({ steps: 3, activeMs: 3_500, costUsd: 0.5 });
  });

  // fails if: a limit is reached one call late or one call early, or the wrong limit is named
  it.each([
    { spent: { steps: 63, activeMs: 1_799_999, costUsd: 4.99 }, reached: null },
    { spent: { steps: 64, activeMs: 0, costUsd: 0 }, reached: "step_limit" },
    { spent: { steps: 1, activeMs: 1_800_000, costUsd: 0 }, reached: "active_time_limit" },
    { spent: { steps: 1, activeMs: 0, costUsd: 5 }, reached: "cost_limit" },
    { spent: { steps: 64, activeMs: 1_800_000, costUsd: 5 }, reached: "step_limit" },
    { spent: { steps: 2, activeMs: 1_800_000, costUsd: 5 }, reached: "active_time_limit" },
  ])("with $spent spent, the limit reached is $reached", ({ spent, reached }) => {
    expect(reachedLimit(spent, limits)).toBe(reached);
  });

  // fails if: a reply that spent exactly up to a limit is thrown away, or one bought past a limit is posted
  it.each([
    { spent: { steps: 64, activeMs: 1_800_000, costUsd: 5 }, passed: null },
    { spent: { steps: 65, activeMs: 0, costUsd: 0 }, passed: "step_limit" },
    { spent: { steps: 1, activeMs: 1_800_001, costUsd: 0 }, passed: "active_time_limit" },
    { spent: { steps: 1, activeMs: 0, costUsd: 5.01 }, passed: "cost_limit" },
    { spent: { steps: 64, activeMs: 1_800_001, costUsd: 5.01 }, passed: "active_time_limit" },
  ])("with $spent spent when the agent finished, the limit passed is $passed", ({ spent, passed }) => {
    expect(passedLimit(spent, limits)).toBe(passed);
  });
});
