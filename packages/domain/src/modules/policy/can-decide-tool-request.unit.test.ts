import { describe, expect, it } from "vitest";
import { canDecideToolRequest, canSeeToolRequest } from "./can-decide-tool-request.ts";
import type { AgentManagerFacts } from "./can-manage-agents.ts";

const person = (change: Partial<AgentManagerFacts> = {}): AgentManagerFacts => ({
  userId: "user",
  role: "member",
  canManageAgents: false,
  agentCreation: "owners",
  inAgentGroup: false,
  ...change,
});

describe("canSeeToolRequest", () => {
  // fails if: the card, with the Tool's name and the agent's reason, reaches who does not read the Room or does not see
  // the workspace's Tools by name (the 404 rule inside the workspace)
  it.each([
    ["an Owner who reads the Room", person({ role: "owner" }), true, true],
    ["a member allowed to create agents who reads the Room", person({ canManageAgents: true }), true, true],
    ["a member when everyone creates agents", person({ agentCreation: "everyone" }), true, true],
    ["a member of a chosen group", person({ agentCreation: "groups", inAgentGroup: true }), true, true],
    ["a member who does not create agents", person(), true, false],
    ["a manager who does not create agents", person({ role: "manager" }), true, false],
    ["an Owner who does not read the Room", person({ role: "owner" }), false, false],
    ["someone no longer in the workspace", undefined, true, false],
  ] as const)("%s", (_, viewer, readsRoom, expected) => {
    expect(canSeeToolRequest({ viewer, readsRoom })).toBe(expected);
  });
});

describe("canDecideToolRequest", () => {
  // fails if: anyone but an Owner gives an agent a Tool from a request
  it.each([
    ["an Owner", "owner", true],
    ["a manager", "manager", false],
    ["a member", "member", false],
  ] as const)("%s", (_, role, expected) => {
    expect(canDecideToolRequest({ role })).toBe(expected);
  });
});
