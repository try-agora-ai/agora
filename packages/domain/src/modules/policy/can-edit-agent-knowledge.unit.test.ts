import { expect, it } from "vitest";
import { canEditAgentKnowledge } from "./can-edit-agent-knowledge.ts";
import type { AgentManagerFacts } from "./can-manage-agents.ts";

// #753 (ADR-0082): saving an agent asks to manage it and to read every Collection it knew and will know.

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
const read = { hasActiveGrant: true };
const unread = { hasActiveGrant: false };

// fails if: someone saves an agent with a Collection they do not read, before or after, or one who reads them all and
// manages the agent cannot
it.each([
  {
    name: "an Owner, with Collections granted to no one",
    person: owner,
    collections: [unread, unread],
    expected: true,
  },
  { name: "an Owner, on someone else's agent", person: owner, createdBy: GRACE, collections: [unread], expected: true },
  { name: "an allowed member who reads every one", person: allowed, collections: [read, read], expected: true },
  { name: "an allowed member, without Collections", person: allowed, collections: [], expected: true },
  { name: "an allowed member missing one", person: allowed, collections: [read, unread], expected: false },
  { name: "an allowed member missing the only one", person: allowed, collections: [unread], expected: false },
  {
    name: "an allowed member, on someone else's agent",
    person: allowed,
    createdBy: GRACE,
    collections: [read],
    expected: false,
  },
  { name: "a member not allowed who reads every one", person: notAllowed, collections: [read], expected: false },
])("$name: $expected", ({ person, createdBy = ADA, collections, expected }) => {
  expect(canEditAgentKnowledge(person, { createdBy }, collections)).toBe(expected);
});

// fails if: creating an agent with Collections ignores what the person reads or whether they create agents
it.each([
  { name: "an allowed member who reads it", person: allowed, collections: [read], expected: true },
  { name: "an allowed member who does not read it", person: allowed, collections: [unread], expected: false },
  { name: "a member not allowed", person: notAllowed, collections: [], expected: false },
])("creating, $name: $expected", ({ person, collections, expected }) => {
  expect(canEditAgentKnowledge(person, undefined, collections)).toBe(expected);
});
