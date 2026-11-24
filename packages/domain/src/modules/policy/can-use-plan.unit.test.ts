import { expect, it } from "vitest";
import { canIndexKnowledge, canStoreFile, canUseModel, type PlanFacts } from "./can-use-plan.ts";

const unlimited: PlanFacts = {
  allowedModels: null,
  storedFileBytesLimit: null,
  indexedChunksLimit: null,
  storedFileBytes: 0,
  indexedChunks: 0,
};

// fails if: a plan that lists its models lets another run, or one listed (or a plan without a list) is refused (ADR-0149)
it.each<{ name: string; allowed: string[] | null; model: string; expected: boolean }>([
  { name: "a plan without a list, an expensive model", allowed: null, model: "gpt-6.2-astra", expected: true },
  { name: "a plan with a list, a model on it", allowed: ["gpt-6-luna"], model: "gpt-6-luna", expected: true },
  { name: "a plan with a list, a model off it", allowed: ["gpt-6-luna"], model: "gpt-6.2-astra", expected: false },
  { name: "a plan with an empty list", allowed: [], model: "gpt-6-luna", expected: false },
])("canUseModel, $name: $expected", ({ allowed, model, expected }) => {
  expect(canUseModel({ ...unlimited, allowedModels: allowed }, model)).toBe(expected);
});

// fails if: what is kept plus what comes in may pass the plan's limit, or reaching it exactly is refused (ADR-0149)
it.each<{ name: string; limit: number | null; stored: number; incoming: number; expected: boolean }>([
  { name: "no limit", limit: null, stored: 5_000, incoming: 9_000, expected: true },
  { name: "below the limit", limit: 1_000, stored: 400, incoming: 500, expected: true },
  { name: "reaching it exactly", limit: 1_000, stored: 400, incoming: 600, expected: true },
  { name: "one past it", limit: 1_000, stored: 400, incoming: 601, expected: false },
  { name: "already past it, nothing more", limit: 1_000, stored: 1_200, incoming: 0, expected: false },
])("canStoreFile and canIndexKnowledge, $name: $expected", ({ limit, stored, incoming, expected }) => {
  expect(canStoreFile({ ...unlimited, storedFileBytesLimit: limit, storedFileBytes: stored }, incoming)).toBe(expected);
  expect(canIndexKnowledge({ ...unlimited, indexedChunksLimit: limit, indexedChunks: stored }, incoming)).toBe(
    expected,
  );
});

// fails if: the file limit is read for knowledge, or the other way around (ADR-0149)
it("each limit answers only for its own measure", () => {
  const facts: PlanFacts = {
    allowedModels: null,
    storedFileBytesLimit: 100,
    indexedChunksLimit: 10,
    storedFileBytes: 100,
    indexedChunks: 0,
  };
  expect(canStoreFile(facts, 1)).toBe(false);
  expect(canIndexKnowledge(facts, 10)).toBe(true);
});
