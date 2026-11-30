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
  const WORKSPACE = { audienceCollectionId: null };
  const COLLECTION = { audienceCollectionId: "collection" };
  // fails if: the card, with the Tool's name and the agent's reason, reaches who is not an active member of the Room,
  // does not see the workspace's Tools by name, or a request whose Tool moved to a Collection's audience
  it.each([
    ["an Owner in the Room", person({ role: "owner" }), true, WORKSPACE, true],
    ["a member allowed to create agents", person({ canManageAgents: true }), true, WORKSPACE, true],
    ["a member when everyone creates agents", person({ agentCreation: "everyone" }), true, WORKSPACE, true],
    ["a member of a chosen group", person({ agentCreation: "groups", inAgentGroup: true }), true, WORKSPACE, true],
    ["a member who does not create agents", person(), true, WORKSPACE, false],
    ["a manager who does not create agents", person({ role: "manager" }), true, WORKSPACE, false],
    ["an Owner who reads the Room without being in it", person({ role: "owner" }), false, WORKSPACE, false],
    ["an Owner, once the Tool moved to a Collection", person({ role: "owner" }), true, COLLECTION, false],
    ["someone no longer in the workspace", undefined, true, WORKSPACE, false],
  ] as const)("%s", (_, viewer, activeMember, tool, expected) => {
    expect(canSeeToolRequest({ viewer, activeMember, tool })).toBe(expected);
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
