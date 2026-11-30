import { expect, it } from "vitest";
import { canTalkToAgent } from "./can-talk-to-agent.ts";

const everyone = { kind: "workspace" as const, userIds: [], groupIds: [] };
const chosen = { kind: "chosen" as const, userIds: ["ana"], groupIds: ["sales"] };

// fails if: the workspace audience refuses a person of the workspace or lets in one who left; a chosen audience lets
// in someone neither chosen nor in a chosen group, refuses one who is, or locks out who manages the agent (#1408)
it.each([
  {
    name: "a member, audience everyone",
    audience: everyone,
    userId: "bia",
    role: "member",
    groupIds: [],
    manages: false,
    expected: true,
  },
  {
    name: "a person who left, audience everyone",
    audience: everyone,
    userId: "bia",
    role: null,
    groupIds: [],
    manages: false,
    expected: false,
  },
  {
    name: "a chosen person",
    audience: chosen,
    userId: "ana",
    role: "member",
    groupIds: [],
    manages: false,
    expected: true,
  },
  {
    name: "a person of a chosen group",
    audience: chosen,
    userId: "bia",
    role: "member",
    groupIds: ["sales"],
    manages: false,
    expected: true,
  },
  {
    name: "a person of another group",
    audience: chosen,
    userId: "bia",
    role: "member",
    groupIds: ["support"],
    manages: false,
    expected: false,
  },
  {
    name: "a member not chosen",
    audience: chosen,
    userId: "bia",
    role: "member",
    groupIds: [],
    manages: false,
    expected: false,
  },
  {
    name: "an Owner not chosen",
    audience: chosen,
    userId: "bia",
    role: "owner",
    groupIds: [],
    manages: true,
    expected: true,
  },
  {
    name: "the creator who manages it",
    audience: chosen,
    userId: "bia",
    role: "member",
    groupIds: [],
    manages: true,
    expected: true,
  },
  {
    name: "a chosen person who left",
    audience: chosen,
    userId: "ana",
    role: null,
    groupIds: [],
    manages: false,
    expected: false,
  },
] as const)("$name talks to the agent: $expected", ({ audience, userId, role, groupIds, manages, expected }) => {
  expect(canTalkToAgent({ userId, role, groupIds, managesAgent: manages }, audience)).toBe(expected);
});
