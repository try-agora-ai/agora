import { expect, it } from "vitest";
import { type AgentManagerFacts, canCreateAgent, canManageAgents } from "./can-manage-agents.ts";

const ADA = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const GRACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";

const owner: AgentManagerFacts = {
  userId: ADA,
  role: "owner",
  canManageAgents: false,
  agentCreation: "owners",
  inAgentGroup: false,
};
const allowed: AgentManagerFacts = {
  userId: ADA,
  role: "member",
  canManageAgents: true,
  agentCreation: "owners",
  inAgentGroup: false,
};
const notAllowed: AgentManagerFacts = {
  userId: ADA,
  role: "member",
  canManageAgents: false,
  agentCreation: "owners",
  inAgentGroup: false,
};
const everyone: AgentManagerFacts = { ...notAllowed, agentCreation: "everyone" };
const inGroup: AgentManagerFacts = { ...notAllowed, agentCreation: "groups", inAgentGroup: true };
const outOfGroup: AgentManagerFacts = { ...notAllowed, agentCreation: "groups" };

// fails if: creating ignores the role, the authorization an Owner gives (#10, #16) or "Who can create agents" (#948)
it.each([
  { name: "an Owner without the flag", person: owner, expected: true },
  { name: "an Owner with the flag", person: { ...owner, canManageAgents: true }, expected: true },
  { name: "a member allowed by an Owner", person: allowed, expected: true },
  { name: "a member not allowed", person: notAllowed, expected: false },
  { name: "a member not allowed, with Everyone (#948)", person: everyone, expected: true },
  { name: "a member of a chosen group (#996)", person: inGroup, expected: true },
  { name: "a member out of the chosen groups (#996)", person: outOfGroup, expected: false },
  {
    name: "a member out of the chosen groups, allowed by an Owner",
    person: { ...outOfGroup, canManageAgents: true },
    expected: true,
  },
  {
    name: "a Manager out of the chosen groups (ADR-0107)",
    person: { ...outOfGroup, role: "manager" as const },
    expected: false,
  },
  { name: "an Owner out of the chosen groups", person: { ...outOfGroup, role: "owner" as const }, expected: true },
  {
    name: "a member of a group, with Owners only",
    person: { ...inGroup, agentCreation: "owners" as const },
    expected: false,
  },
])("creating an agent, $name: $expected", ({ person, expected }) => {
  expect(canCreateAgent(person)).toBe(expected);
  expect(canManageAgents(person)).toBe(expected);
});

// fails if: an allowed member changes someone else's agent, or a creator keeps the right after losing the authorization
it.each([
  { name: "an Owner, on an agent someone else created", person: owner, createdBy: GRACE, expected: true },
  { name: "an Owner, on their own agent", person: owner, createdBy: ADA, expected: true },
  { name: "an allowed member, on their own agent", person: allowed, createdBy: ADA, expected: true },
  { name: "an allowed member, on someone else's agent", person: allowed, createdBy: GRACE, expected: false },
  { name: "the creator, no longer allowed", person: notAllowed, createdBy: ADA, expected: false },
  { name: "a member not allowed, on someone else's agent", person: notAllowed, createdBy: GRACE, expected: false },
  { name: "a member with Everyone, on their own agent", person: everyone, createdBy: ADA, expected: true },
  { name: "a member with Everyone, on someone else's agent", person: everyone, createdBy: GRACE, expected: false },
  { name: "a member of a chosen group, on their own agent", person: inGroup, createdBy: ADA, expected: true },
  { name: "a member of a chosen group, on someone else's agent", person: inGroup, createdBy: GRACE, expected: false },
  { name: "the creator, out of the chosen groups", person: outOfGroup, createdBy: ADA, expected: false },
])("changing an agent, $name: $expected", ({ person, createdBy, expected }) => {
  expect(canManageAgents(person, { createdBy })).toBe(expected);
});

// fails if: an Owner can edit the Agora-owned Metis through a run's UI links
it("an Owner cannot manage an Agora-owned agent", () => {
  const actor = {
    userId: "owner",
    role: "owner" as const,
    canManageAgents: true,
    agentCreation: "everyone" as const,
    inAgentGroup: false,
  };
  const metis = { createdBy: "owner", origin: "agora" };
  expect(canManageAgents(actor, metis)).toBe(false);
});
