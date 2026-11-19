import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import {
  type ConversationFacts,
  canChangeConversation,
  canChangeRoom,
  canChangeRoomMembers,
  canReadConversation,
  canSeeRoom,
} from "./can-read-conversation.ts";

// ADR-0086: a personal conversation exists only for its owner, its one active member; an Owner of the workspace,
// who reads every Room, does not read it.

const member: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const itsOwner: ConversationFacts = { kind: "personal", membership: { role: "member", status: "active" } };
const outside: ConversationFacts = { kind: "personal", membership: null };
const suspended: ConversationFacts = { kind: "personal", membership: { role: "member", status: "suspended" } };
const roomMember: ConversationFacts = { kind: "room", membership: { role: "member", status: "active" } };
const outsideRoom: ConversationFacts = { kind: "room", membership: null };

// fails if: a personal conversation is there for someone who is not its active member, or a Room stops being there
// for someone outside it, whom each Room policy then decides on
it.each<{ name: string; actor: AuthContext; facts: ConversationFacts; expected: boolean }>([
  { name: "the owner of a personal conversation", actor: member, facts: itsOwner, expected: true },
  { name: "another person, of a personal conversation", actor: member, facts: outside, expected: false },
  { name: "an Owner of the workspace, of a personal conversation", actor: owner, facts: outside, expected: false },
  { name: "a member no longer active, of a personal conversation", actor: member, facts: suspended, expected: false },
  { name: "a member, of a Room", actor: member, facts: roomMember, expected: true },
  { name: "a person outside, of a Room", actor: member, facts: outsideRoom, expected: true },
])("there, for $name: $expected", ({ actor, facts, expected }) => {
  expect(canSeeRoom(actor, facts)).toBe(expected);
});

// fails if: someone other than the active owner reads, renames or deletes a personal conversation, or a Room is
// taken for a personal conversation
it.each<{ name: string; actor: AuthContext; facts: ConversationFacts; expected: boolean }>([
  { name: "its owner", actor: member, facts: itsOwner, expected: true },
  { name: "another person", actor: member, facts: outside, expected: false },
  { name: "an Owner of the workspace", actor: owner, facts: outside, expected: false },
  { name: "a member no longer active", actor: member, facts: suspended, expected: false },
  { name: "a member of a Room", actor: member, facts: roomMember, expected: false },
])("read and change, $name: $expected", ({ actor, facts, expected }) => {
  expect(canReadConversation(actor, facts)).toBe(expected);
  expect(canChangeConversation(actor, facts)).toBe(expected);
});

// fails if: someone, an Owner of the workspace or the owner of the conversation, can change the members of a personal
// conversation, or a Room stops taking a change of members
it.each<{ name: string; actor: AuthContext; facts: ConversationFacts; expected: boolean }>([
  { name: "the owner, of a personal conversation", actor: member, facts: itsOwner, expected: false },
  { name: "an Owner of the workspace, of a personal conversation", actor: owner, facts: outside, expected: false },
  { name: "a member, of a Room", actor: member, facts: roomMember, expected: true },
])("change of members, $name: $expected", ({ actor, facts, expected }) => {
  expect(canChangeRoomMembers(actor, facts)).toBe(expected);
});

// ADR-0135: a direct message exists only for its two people, its active members; an Owner or a Manager of the
// workspace, who may read every Room, does not read it, and nobody changes its members, name or archive.
const manager: AuthContext = { userId: "u1", workspaceId: "w1", role: "manager" };
const itsPerson: ConversationFacts = { kind: "direct", membership: { role: "member", status: "active" } };
const outsideDirect: ConversationFacts = { kind: "direct", membership: null };
const suspendedDirect: ConversationFacts = { kind: "direct", membership: { role: "member", status: "suspended" } };

// fails if: a direct message is there for someone who is not one of its active people
it.each<{ name: string; actor: AuthContext; facts: ConversationFacts; expected: boolean }>([
  { name: "one of its two people", actor: member, facts: itsPerson, expected: true },
  { name: "a third person", actor: member, facts: outsideDirect, expected: false },
  { name: "an Owner of the workspace", actor: owner, facts: outsideDirect, expected: false },
  { name: "a Manager of the workspace", actor: manager, facts: outsideDirect, expected: false },
  { name: "one of its people no longer active", actor: member, facts: suspendedDirect, expected: false },
])("a direct message there, for $name: $expected", ({ actor, facts, expected }) => {
  expect(canSeeRoom(actor, facts)).toBe(expected);
});

// fails if: a direct message is read or changed as a personal conversation, or takes a change of members, of its name
// or of its archive, by one of its people or an Owner; or a Room or a personal conversation stops taking its own
it.each<{ name: string; actor: AuthContext; facts: ConversationFacts; members: boolean; room: boolean }>([
  { name: "one of the people of a direct message", actor: member, facts: itsPerson, members: false, room: false },
  { name: "an Owner, of a direct message", actor: owner, facts: outsideDirect, members: false, room: false },
  { name: "the owner of a personal conversation", actor: member, facts: itsOwner, members: false, room: true },
  { name: "a member of a Room", actor: member, facts: roomMember, members: true, room: true },
])("changes of a direct message, $name: members $members, Room $room", ({ actor, facts, members, room }) => {
  expect(canReadConversation(actor, facts)).toBe(facts.kind === "personal");
  expect(canChangeRoomMembers(actor, facts)).toBe(members);
  expect(canChangeRoom(actor, facts)).toBe(room);
});
