import { expect, it } from "vitest";
import { canUseToolInRoom } from "./can-use-tool-in-room.ts";

const A = "collection-a";
const B = "collection-b";
const tool = { status: "active" as const, audienceCollectionId: null, needsReconnecting: false };

// fails if: a Tool applies in a Room without the Collection of its audience, a retired one or one whose account needs
// reconnecting applies anywhere, or an agent gets a Tool it was not given (#384, P6, P8)
it.each([
  { name: "audience Workspace, in a Room with no Collection", facts: {}, expected: true },
  { name: "audience Workspace, in a Room with a Collection", facts: { roomCollectionIds: [B] }, expected: true },
  {
    name: "audience A, in a Room with A",
    facts: { audienceCollectionId: A, roomCollectionIds: [B, A] },
    expected: true,
  },
  {
    name: "audience A, in a Room with B only",
    facts: { audienceCollectionId: A, roomCollectionIds: [B] },
    expected: false,
  },
  { name: "audience A, in a Room with no Collection", facts: { audienceCollectionId: A }, expected: false },
  { name: "retired", facts: { status: "retired" as const }, expected: false },
  { name: "its Connection needs reconnecting", facts: { needsReconnecting: true }, expected: false },
  { name: "the agent's version does not have it", facts: { agentHasTool: false }, expected: false },
])("a Tool $name: $expected", ({ facts, expected }) => {
  const { roomCollectionIds = [], agentHasTool = true, ...toolFacts } = facts;
  expect(canUseToolInRoom({ tool: { ...tool, ...toolFacts }, agentHasTool, roomCollectionIds })).toBe(expected);
});
