import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { canEndCall, canStartCall } from "./can-start-call.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };
const admin = { role: "admin", status: "active" } as const;

type StartCase = {
  name: string;
  actor: AuthContext;
  facts: RoomAccessFacts & { archived: boolean; meetingBotConfigured: boolean };
  expected: boolean;
};

// fails if: someone other than an active admin of an open Room with a meeting bot brings agents to a call
it.each<StartCase>([
  {
    name: "an active admin",
    actor: member,
    facts: { membership: admin, archived: false, meetingBotConfigured: true },
    expected: true,
  },
  {
    name: "an active member who is not an admin",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, archived: false, meetingBotConfigured: true },
    expected: false,
  },
  {
    name: "a suspended admin",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" }, archived: false, meetingBotConfigured: true },
    expected: false,
  },
  {
    name: "an admin of an archived Room",
    actor: member,
    facts: { membership: admin, archived: true, meetingBotConfigured: true },
    expected: false,
  },
  {
    name: "no meeting bot configured",
    actor: member,
    facts: { membership: admin, archived: false, meetingBotConfigured: false },
    expected: false,
  },
  {
    name: "an Owner outside the Room",
    actor: owner,
    facts: { membership: null, archived: false, meetingBotConfigured: true },
    expected: false,
  },
])("start: $name: $expected", ({ actor, facts, expected }) => {
  expect(canStartCall(actor, facts)).toBe(expected);
});

// fails if: a member who did not start the call ends it, or its starter or an admin cannot
it.each<{ name: string; facts: RoomAccessFacts & { startedBy: string }; expected: boolean }>([
  {
    name: "who started it",
    facts: { membership: { role: "member", status: "active" }, startedBy: "u2" },
    expected: true,
  },
  { name: "an admin who did not", facts: { membership: admin, startedBy: "u9" }, expected: true },
  {
    name: "a member who did not",
    facts: { membership: { role: "member", status: "active" }, startedBy: "u9" },
    expected: false,
  },
  {
    name: "who started it, now suspended",
    facts: { membership: { role: "admin", status: "suspended" }, startedBy: "u2" },
    expected: false,
  },
  { name: "someone outside the Room", facts: { membership: null, startedBy: "u2" }, expected: false },
])("end: $name: $expected", ({ facts, expected }) => {
  expect(canEndCall(member, facts)).toBe(expected);
});
