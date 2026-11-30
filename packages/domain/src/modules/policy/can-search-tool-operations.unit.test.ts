import { describe, expect, it } from "vitest";
import type { AgentManagerFacts } from "./can-manage-agents.ts";
import { canSuggestToolInRoom, unavailableOperationReason } from "./can-search-tool-operations.ts";

const IN_ROOM = "collection-in-room";
const ELSEWHERE = "collection-elsewhere";

const tool = (change: Partial<{ needsReconnecting: boolean; audienceCollectionId: string | null }> = {}) => ({
  status: "active" as const,
  audienceCollectionId: null,
  needsReconnecting: false,
  ...change,
});

describe("unavailableOperationReason", () => {
  // fails if: the search names a Tool of another audience, a retired one, or misses the reason an Owner resolves
  it.each([
    ["an operation that applies", { tool: tool(), operationOff: false }, null],
    ["an operation the Owner turned off", { tool: tool(), operationOff: true }, "turned_off"],
    [
      "a Tool whose account needs reconnecting",
      { tool: tool({ needsReconnecting: true }), operationOff: false },
      "needs_reconnecting",
    ],
    [
      "a Tool of a Collection the agent reaches in the Room, to reconnect",
      { tool: tool({ needsReconnecting: true, audienceCollectionId: IN_ROOM }), operationOff: false },
      "needs_reconnecting",
    ],
    [
      "a Tool of a Collection the Room does not have, to reconnect",
      { tool: tool({ needsReconnecting: true, audienceCollectionId: ELSEWHERE }), operationOff: false },
      null,
    ],
    [
      "a turned-off operation of a Tool of a Collection the Room does not have",
      { tool: tool({ audienceCollectionId: ELSEWHERE }), operationOff: true },
      null,
    ],
    [
      "a retired Tool",
      { tool: { ...tool({ needsReconnecting: true }), status: "retired" as const }, operationOff: true },
      null,
    ],
  ] as const)("%s", (_, given, expected) => {
    expect(unavailableOperationReason({ ...given, agentHasTool: true, collectionIds: [IN_ROOM] })).toBe(expected);
  });

  it("names nothing of a Tool the agent version does not have, nor of a suspended agent", () => {
    const off = { tool: tool({ needsReconnecting: true }), operationOff: true, collectionIds: [] };
    expect(unavailableOperationReason({ ...off, agentHasTool: false })).toBe(null);
    expect(unavailableOperationReason({ ...off, agentHasTool: true, agentActive: false })).toBe(null);
  });
});

const person = (change: Partial<AgentManagerFacts> = {}): AgentManagerFacts => ({
  userId: "user",
  role: "member",
  canManageAgents: false,
  agentCreation: "owners",
  inAgentGroup: false,
  ...change,
});
const owner = person({ role: "owner" });
const allowedMember = person({ canManageAgents: true });
const member = person();

describe("canSuggestToolInRoom", () => {
  const facts = {
    tool: { status: "active" as const, audienceCollectionId: null },
    agentHasTool: false,
    requester: owner,
    roomPeople: [owner, allowedMember],
    byRoutine: false,
  };

  // fails if: a Tool reaches a Room whose people do not all see the workspace's Tools, or a Routine's run
  it.each([
    ["who asked and every person of the Room see the Tools", facts, true],
    [
      "everyone creates agents in the workspace",
      {
        ...facts,
        requester: person({ agentCreation: "everyone" }),
        roomPeople: [person({ agentCreation: "everyone" })],
      },
      true,
    ],
    ["who asked cannot see the Tools", { ...facts, requester: member }, false],
    ["who asked left the workspace", { ...facts, requester: undefined }, false],
    ["a person of the Room cannot see the Tools", { ...facts, roomPeople: [owner, member] }, false],
    ["a person of the Room left the workspace", { ...facts, roomPeople: [owner, undefined] }, false],
    ["a Routine sent the request", { ...facts, byRoutine: true }, false],
    ["the agent already has the Tool", { ...facts, agentHasTool: true }, false],
    ["the Tool is retired", { ...facts, tool: { status: "retired" as const, audienceCollectionId: null } }, false],
    [
      "the Tool is for a Collection",
      { ...facts, tool: { status: "active" as const, audienceCollectionId: IN_ROOM } },
      false,
    ],
  ] as const)("%s", (_, given, expected) => {
    expect(canSuggestToolInRoom(given)).toBe(expected);
  });
});
