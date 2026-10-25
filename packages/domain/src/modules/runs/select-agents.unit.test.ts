import { expect, it } from "vitest";
import { refuseAgentRequests, selectAgentsToRun } from "./select-agents.ts";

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

// #383 (P1 of epic #4): a message calls at most 3 agents, and an agent of the Room takes at most 5 waiting requests.
// The counts of waiting requests are literal; the caps are the defaults of the configuration.
const CAPS = { maxAgents: 3, maxQueued: 5 };

// fails if: one of the caps on the agents a message calls is broken, or refuses a message within them
it.each([
  { rule: "three agents in a message are taken", agents: ["a", "b", "c"], queued: {}, expected: undefined },
  {
    rule: "a fourth agent in a message refuses it whole",
    agents: ["a", "b", "c", "d"],
    queued: {},
    expected: { code: "too_many_agents" },
  },
  { rule: "an agent with four requests waiting takes a fifth", agents: ["a"], queued: { a: 4 }, expected: undefined },
  {
    rule: "an agent with five requests waiting refuses the message",
    agents: ["a", "b"],
    queued: { b: 5 },
    expected: { code: "agent_queue_full", agentId: "b" },
  },
  {
    rule: "the first full agent in the message's order is the one named",
    agents: ["a", "b"],
    queued: { a: 6, b: 5 },
    expected: { code: "agent_queue_full", agentId: "a" },
  },
  {
    rule: "too many agents is told before a full queue",
    agents: ["a", "b", "c", "d"],
    queued: { a: 5 },
    expected: { code: "too_many_agents" },
  },
] as const)("$rule", ({ agents, queued, expected }) => {
  const queuedByAgent = new Map<string, number>(Object.entries(queued));
  expect(refuseAgentRequests({ agentIds: [...agents], queuedByAgent, ...CAPS })).toEqual(expected);
});
