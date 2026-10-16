import { describe, expect, it } from "vitest";
import { afterModelCall, afterWork, passedLimit, reachedLimit } from "./run-budget.ts";

const limits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };

describe("a run's budget (#20)", () => {
  // fails if: a call to the model is not one step, or its cost is not added, in millionths of a dollar, to what the
  // run spent
  it("each call to the model adds one step and its cost", () => {
    const once = afterModelCall({ steps: 0, activeMs: 0, costMicroUsd: 0 }, { costUsd: 0.25 });
    const twice = afterModelCall(once, { costUsd: 1.5 });

    expect(twice).toEqual({ steps: 2, activeMs: 0, costMicroUsd: 1_750_000 });
  });

  // fails if: the cost is summed in floating point, so 25 calls of US$ 0.20 come to 5.000000000000002 and pass the
  // ceiling of US$ 5 they spent exactly (review of #198, round 2)
  it("25 calls of US$ 0.20 spend exactly US$ 5, which reaches the limit of cost without passing it", () => {
    let spent = { steps: 0, activeMs: 0, costMicroUsd: 0 };
    for (let call = 0; call < 25; call++) spent = afterModelCall(spent, { costUsd: 0.2 });

    expect(spent).toEqual({ steps: 25, activeMs: 0, costMicroUsd: 5_000_000 });
    expect(reachedLimit(spent, limits)).toBe("cost_limit");
    expect(passedLimit(spent, limits)).toBe(null);
  });

  // fails if: the provider's cost of a call, a fraction of a dollar, is not rounded to the nearest millionth
  it.each([
    { costUsd: 2.01, costMicroUsd: 2_010_000 },
    { costUsd: 0.000010700000000000001, costMicroUsd: 11 },
    { costUsd: 0.0000004, costMicroUsd: 0 },
    { costUsd: 0, costMicroUsd: 0 },
  ])("a call that cost US$ $costUsd adds $costMicroUsd millionths of a dollar", ({ costUsd, costMicroUsd }) => {
    expect(afterModelCall({ steps: 0, activeMs: 0, costMicroUsd: 0 }, { costUsd }).costMicroUsd).toBe(costMicroUsd);
  });

  // fails if: active work is not summed, or a clock that went back takes time away
  it("active work adds up, and a clock that went back adds nothing", () => {
    const worked = afterWork(afterWork({ steps: 3, activeMs: 1_000, costMicroUsd: 500_000 }, 2_500), -400);

    expect(worked).toEqual({ steps: 3, activeMs: 3_500, costMicroUsd: 500_000 });
  });

  // fails if: a limit is reached one call late or one call early, or the wrong limit is named
  it.each([
    { spent: { steps: 63, activeMs: 1_799_999, costMicroUsd: 4_999_999 }, reached: null },
    { spent: { steps: 64, activeMs: 0, costMicroUsd: 0 }, reached: "step_limit" },
    { spent: { steps: 1, activeMs: 1_800_000, costMicroUsd: 0 }, reached: "active_time_limit" },
    { spent: { steps: 1, activeMs: 0, costMicroUsd: 5_000_000 }, reached: "cost_limit" },
    { spent: { steps: 64, activeMs: 1_800_000, costMicroUsd: 5_000_000 }, reached: "step_limit" },
    { spent: { steps: 2, activeMs: 1_800_000, costMicroUsd: 5_000_000 }, reached: "active_time_limit" },
  ])("with $spent spent, the limit reached is $reached", ({ spent, reached }) => {
    expect(reachedLimit(spent, limits)).toBe(reached);
  });

  // fails if: a reply that spent exactly up to a limit is thrown away, or one bought past a limit is posted
  it.each([
    { spent: { steps: 64, activeMs: 1_800_000, costMicroUsd: 5_000_000 }, passed: null },
    { spent: { steps: 65, activeMs: 0, costMicroUsd: 0 }, passed: "step_limit" },
    { spent: { steps: 1, activeMs: 1_800_001, costMicroUsd: 0 }, passed: "active_time_limit" },
    { spent: { steps: 1, activeMs: 0, costMicroUsd: 5_000_001 }, passed: "cost_limit" },
    { spent: { steps: 64, activeMs: 1_800_001, costMicroUsd: 5_000_001 }, passed: "active_time_limit" },
  ])("with $spent spent when the agent finished, the limit passed is $passed", ({ spent, passed }) => {
    expect(passedLimit(spent, limits)).toBe(passed);
  });
});
