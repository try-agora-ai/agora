import { expect, it } from "vitest";
import { selectAgentsToRun } from "./select-agents.ts";

// #18, item 1: who answers is decided without a language model, by crossing the message's mentions with the agents
// of the Room. Ids are literal: "atlas" and "scout" are in the Room, "nova" is not, "ada" is a person.

const ATLAS = { type: "agent", id: "atlas" } as const;
const SCOUT = { type: "agent", id: "scout" } as const;
const NOVA = { type: "agent", id: "nova" } as const;
const ADA = { type: "user", id: "ada" } as const;
const IN_ROOM = ["atlas", "scout"];

// fails if: one of the rules of who triggers an agent is broken
it.each([
  { rule: "a person mentioning an agent of the Room calls it", author: "user", mentions: [ATLAS], expected: ["atlas"] },
  {
    rule: "a person mentioning two agents of the Room calls both, in the message's order",
    author: "user",
    mentions: [SCOUT, ADA, ATLAS],
    expected: ["scout", "atlas"],
  },
  { rule: "a message without mentions calls no one", author: "user", mentions: [], expected: [] },
  { rule: "a message that mentions only people calls no agent", author: "user", mentions: [ADA], expected: [] },
  { rule: "a message written by an agent never calls an agent", author: "agent", mentions: [ATLAS], expected: [] },
  { rule: "an event of the system never calls an agent", author: "system", mentions: [ATLAS], expected: [] },
  {
    rule: "an agent that is not in the Room is not called",
    author: "user",
    mentions: [NOVA, ATLAS],
    expected: ["atlas"],
  },
  { rule: "an agent mentioned twice is called once", author: "user", mentions: [ATLAS, ATLAS], expected: ["atlas"] },
] as const)("$rule", ({ author, mentions, expected }) => {
  expect(selectAgentsToRun({ authorType: author, mentions: [...mentions], agentsInRoom: IN_ROOM })).toEqual(expected);
});
