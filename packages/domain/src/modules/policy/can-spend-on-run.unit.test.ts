import { expect, it } from "vitest";
import { type AgentCapFacts, agentCapDecision, canStartWorking } from "./can-spend-on-run.ts";

// fails if: a Run starts past the workspace's limit, the last place is refused, or no limit holds a Run (ADR-0164)
it.each<{ name: string; working: number; limit: number | null; expected: boolean }>([
  { name: "no limit, many working", working: 40, limit: null, expected: true },
  { name: "below the limit", working: 1, limit: 3, expected: true },
  { name: "the last place", working: 2, limit: 3, expected: true },
  { name: "at the limit", working: 3, limit: 3, expected: false },
  { name: "past the limit", working: 4, limit: 3, expected: false },
])("canStartWorking, $name: $expected", ({ working, limit, expected }) => {
  expect(canStartWorking({ working, limit })).toBe(expected);
});

const under: AgentCapFacts = {
  mode: "hard",
  dailyMillicredits: 10_000,
  cycleMillicredits: 100_000,
  spentTodayMillicredits: 0,
  spentInCycleMillicredits: 0,
};

// fails if: a cap reached does not refuse in hard mode, refuses in warn mode, or a cap not reached stops the agent
it.each<{ name: string; facts: AgentCapFacts | null; expected: "allow" | "warn" | "refuse" }>([
  { name: "no cap", facts: null, expected: "allow" },
  { name: "under both caps", facts: { ...under, spentTodayMillicredits: 9_999 }, expected: "allow" },
  { name: "the daily cap reached, hard", facts: { ...under, spentTodayMillicredits: 10_000 }, expected: "refuse" },
  {
    name: "the daily cap reached, warn",
    facts: { ...under, mode: "warn", spentTodayMillicredits: 12_000 },
    expected: "warn",
  },
  {
    name: "the cycle's cap reached, hard",
    facts: { ...under, spentInCycleMillicredits: 100_000 },
    expected: "refuse",
  },
  {
    name: "the cycle's cap reached, warn",
    facts: { ...under, mode: "warn", spentInCycleMillicredits: 100_000 },
    expected: "warn",
  },
  {
    name: "only a cycle's cap, a heavy day under it",
    facts: { ...under, dailyMillicredits: null, spentTodayMillicredits: 90_000, spentInCycleMillicredits: 90_000 },
    expected: "allow",
  },
  {
    name: "only a daily cap, a heavy cycle",
    facts: { ...under, cycleMillicredits: null, spentInCycleMillicredits: 900_000 },
    expected: "allow",
  },
])("agentCapDecision, $name: $expected", ({ facts, expected }) => {
  expect(agentCapDecision(facts)).toBe(expected);
});
