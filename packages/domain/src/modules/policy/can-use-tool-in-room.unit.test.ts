import { expect, it } from "vitest";
import { canUseToolInRoom, toolRefusalInRoom } from "./can-use-tool-in-room.ts";

const A = "collection-a";
const B = "collection-b";
const tool = { status: "active" as const, audienceCollectionId: null, needsReconnecting: false };

// fails if: a Tool applies in a Room without the Collection of its audience, a retired one or one whose account needs
// reconnecting applies anywhere, or an agent gets a Tool it was not given (#384, P6, P8)
it.each([
  { name: "audience Workspace, in a Room with no Collection", facts: {}, expected: true },
  { name: "audience Workspace, in a Room with a Collection", facts: { collectionIds: [B] }, expected: true },
  {
    name: "audience A, in a Room with A",
    facts: { audienceCollectionId: A, collectionIds: [B, A] },
    expected: true,
  },
  {
    name: "audience A, in a Room with B only",
    facts: { audienceCollectionId: A, collectionIds: [B] },
    expected: false,
  },
  { name: "audience A, in a Room with no Collection", facts: { audienceCollectionId: A }, expected: false },
  { name: "retired", facts: { status: "retired" as const }, expected: false },
  { name: "its Connection needs reconnecting", facts: { needsReconnecting: true }, expected: false },
  { name: "the agent's version does not have it", facts: { agentHasTool: false }, expected: false },
  { name: "of an agent suspended in the Room (#757)", facts: { agentActive: false }, expected: false },
])("a Tool $name: $expected", ({ facts, expected }) => {
  const { collectionIds = [], agentHasTool = true, agentActive = true, ...toolFacts } = facts;
  expect(canUseToolInRoom({ tool: { ...tool, ...toolFacts }, agentHasTool, agentActive, collectionIds })).toBe(
    expected,
  );
});

// fails if: Room settings shows a Tool filtered without its reason, with the wrong one, or a usable Tool as filtered
// (#422): the reason comes from the same rule the run uses
it.each([
  { name: "audience Workspace", facts: {}, expected: null },
  { name: "audience A, in a Room with A", facts: { audienceCollectionId: A, collectionIds: [A] }, expected: null },
  {
    name: "audience A, in a Room with B only",
    facts: { audienceCollectionId: A, collectionIds: [B] },
    expected: "audience_not_in_room",
  },
  { name: "its Connection needs reconnecting", facts: { needsReconnecting: true }, expected: "needs_reconnecting" },
  {
    name: "needing reconnecting, with an audience out of the Room",
    facts: { needsReconnecting: true, audienceCollectionId: A },
    expected: "needs_reconnecting",
  },
  { name: "retired", facts: { status: "retired" as const }, expected: "retired" },
  { name: "the agent's version does not have it", facts: { agentHasTool: false }, expected: "not_given" },
  {
    name: "of a suspended agent, even one it was not given (#757)",
    facts: { agentActive: false, agentHasTool: false },
    expected: "agent_not_active",
  },
])("the refusal of a Tool $name in a Room: $expected", ({ facts, expected }) => {
  const { collectionIds = [], agentHasTool = true, agentActive = true, ...toolFacts } = facts;
  expect(toolRefusalInRoom({ tool: { ...tool, ...toolFacts }, agentHasTool, agentActive, collectionIds })).toBe(
    expected,
  );
});

// fails if: a run of someone without their own account, or with it refused, uses a personal Tool, or one with it is
// refused; or Room settings, which reads no person's account, filters a personal Tool (#625, ADR-0078)
it.each([
  { name: "with their account connected", requesterAccount: "connected" as const, expected: null },
  { name: "without an account", requesterAccount: "missing" as const, expected: "no_own_account" },
  { name: "with their account refused", requesterAccount: "needs_reconnecting" as const, expected: "no_own_account" },
  { name: "outside a run (Room settings)", requesterAccount: undefined, expected: null },
])("a personal Tool in a run, asked by someone $name: $expected", ({ requesterAccount, expected }) => {
  const facts = {
    tool: { ...tool, accountMode: "personal" as const },
    agentHasTool: true,
    agentActive: true,
    collectionIds: [],
    ...(requesterAccount === undefined ? {} : { requesterAccount }),
  };
  expect(toolRefusalInRoom(facts)).toBe(expected);
});
