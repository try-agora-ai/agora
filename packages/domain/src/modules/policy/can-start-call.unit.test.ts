import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";
import {
  canBeHeardInCall,
  canBeHeardInExternalCall,
  canBringAgentToMeeting,
  canEndCall,
  canJoinCall,
  canStartCall,
  canStayInCall,
} from "./can-start-call.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };
const admin = { role: "admin", status: "active" } as const;

type StartCase = {
  name: string;
  actor: AuthContext;
  facts: RoomAccessFacts & { archived: boolean; callsConfigured: boolean };
  expected: boolean;
};

// fails if: someone other than an active admin of an open Room where calls are configured starts a call
it.each<StartCase>([
  {
    name: "an active admin",
    actor: member,
    facts: { membership: admin, archived: false, callsConfigured: true },
    expected: true,
  },
  {
    name: "an active member who is not an admin",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, archived: false, callsConfigured: true },
    expected: false,
  },
  {
    name: "a suspended admin",
    actor: member,
    facts: { membership: { role: "admin", status: "suspended" }, archived: false, callsConfigured: true },
    expected: false,
  },
  {
    name: "an admin of an archived Room",
    actor: member,
    facts: { membership: admin, archived: true, callsConfigured: true },
    expected: false,
  },
  {
    name: "calls not configured",
    actor: member,
    facts: { membership: admin, archived: false, callsConfigured: false },
    expected: false,
  },
  {
    name: "an Owner outside the Room",
    actor: owner,
    facts: { membership: null, archived: false, callsConfigured: true },
    expected: false,
  },
])("start: $name: $expected", ({ actor, facts, expected }) => {
  expect(canStartCall(actor, facts)).toBe(expected);
});

// fails if: anyone but an active member of an open Room where external meetings are configured brings an agent to one
// (#1230: any active member, not only an admin)
it.each<StartCase>([
  {
    name: "an active member who is not an admin",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, archived: false, callsConfigured: true },
    expected: true,
  },
  {
    name: "an active admin",
    actor: member,
    facts: { membership: admin, archived: false, callsConfigured: true },
    expected: true,
  },
  {
    name: "a suspended member",
    actor: member,
    facts: { membership: { role: "member", status: "suspended" }, archived: false, callsConfigured: true },
    expected: false,
  },
  {
    name: "a member of an archived Room",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, archived: true, callsConfigured: true },
    expected: false,
  },
  {
    name: "external meetings not configured",
    actor: member,
    facts: { membership: { role: "member", status: "active" }, archived: false, callsConfigured: false },
    expected: false,
  },
  {
    name: "an Owner outside the Room",
    actor: owner,
    facts: { membership: null, archived: false, callsConfigured: true },
    expected: false,
  },
])("bring an agent to a meeting: $name: $expected", ({ actor, facts, expected }) => {
  expect(canBringAgentToMeeting(actor, facts)).toBe(expected);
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

// fails if: anyone but an active member of the Room gets into its call (ADR-0138)
it.each<{ name: string; actor: AuthContext; facts: RoomAccessFacts; expected: boolean }>([
  {
    name: "an active member",
    actor: member,
    facts: { membership: { role: "member", status: "active" } },
    expected: true,
  },
  { name: "an active admin", actor: member, facts: { membership: admin }, expected: true },
  {
    name: "a suspended member",
    actor: member,
    facts: { membership: { role: "member", status: "suspended" } },
    expected: false,
  },
  { name: "an Owner outside the Room", actor: owner, facts: { membership: null }, expected: false },
])("join: $name: $expected", ({ actor, facts, expected }) => {
  expect(canJoinCall(actor, facts)).toBe(expected);
});

// fails if: what someone who is not an active member of the Room says in the call is written to it (#1216)
it.each<{ name: string; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active admin", facts: { membership: { role: "admin", status: "active" } }, expected: true },
  { name: "an active member", facts: { membership: { role: "member", status: "active" } }, expected: true },
  { name: "a suspended member", facts: { membership: { role: "member", status: "suspended" } }, expected: false },
  { name: "someone outside the Room", facts: { membership: null }, expected: false },
])("heard in the call, $name: $expected", ({ facts, expected }) => {
  expect(canBeHeardInCall(facts)).toBe(expected);
});

// fails if: an external speaker is written in a call inside a Room, before the gateway gave the notice in the meeting
// (`in_call`), or after someone asked to stop the transcription (#1255)
it.each<{ name: string; facts: Parameters<typeof canBeHeardInExternalCall>[0]; expected: boolean }>([
  {
    name: "a Google Meet call, the gateway in",
    facts: { platform: "google_meet", meetingState: "in_call", transcriptionPaused: false },
    expected: true,
  },
  {
    name: "a call inside the Room",
    facts: { platform: "livekit", meetingState: "in_call", transcriptionPaused: false },
    expected: false,
  },
  {
    name: "the gateway in the lobby",
    facts: { platform: "google_meet", meetingState: "lobby", transcriptionPaused: false },
    expected: false,
  },
  {
    name: "no gateway reporting",
    facts: { platform: "google_meet", meetingState: null, transcriptionPaused: false },
    expected: false,
  },
  {
    name: "the transcription paused",
    facts: { platform: "google_meet", meetingState: "in_call", transcriptionPaused: true },
    expected: false,
  },
])("external speaker heard, $name: $expected", ({ facts, expected }) => {
  expect(canBeHeardInExternalCall(facts)).toBe(expected);
});

// fails if: someone removed from the Room, or suspended in it, stays in its call with a token still valid (#1268)
it.each<{ name: string; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active member", facts: { membership: { role: "member", status: "active" } }, expected: true },
  { name: "a suspended admin", facts: { membership: { role: "admin", status: "suspended" } }, expected: false },
  { name: "someone outside the Room", facts: { membership: null }, expected: false },
])("stays in the call, $name: $expected", ({ facts, expected }) => {
  expect(canStayInCall(facts)).toBe(expected);
});
