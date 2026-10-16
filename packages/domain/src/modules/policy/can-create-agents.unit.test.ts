import { expect, it } from "vitest";
import { type AgentCreatorFacts, canCreateAgents } from "./can-create-agents.ts";

// fails if: an Owner depends on the flag, or a member creates agents without being allowed
it.each<{ name: string; person: AgentCreatorFacts; expected: boolean }>([
  { name: "an Owner without the flag", person: { role: "owner", canManageAgents: false }, expected: true },
  { name: "an Owner with the flag", person: { role: "owner", canManageAgents: true }, expected: true },
  { name: "a member allowed by an Owner", person: { role: "member", canManageAgents: true }, expected: true },
  { name: "a member not allowed", person: { role: "member", canManageAgents: false }, expected: false },
])("$name: $expected", ({ person, expected }) => {
  expect(canCreateAgents(person)).toBe(expected);
});
