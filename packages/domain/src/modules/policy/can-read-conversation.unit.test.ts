import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import {
  type ConversationFacts,
  canChangeConversation,
  canChangeRoomMembers,
  canReadConversation,
  canSeeRoom,
} from "./can-read-conversation.ts";

// ADR-0086: a personal conversation exists only for its owner, its one active member; an Owner of the workspace,
// who reads every Room, does not read it.

const member: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const itsOwner: ConversationFacts = { personal: true, membership: { role: "member", status: "active" } };
const outside: ConversationFacts = { personal: true, membership: null };
const suspended: ConversationFacts = { personal: true, membership: { role: "member", status: "suspended" } };
const roomMember: ConversationFacts = { personal: false, membership: { role: "member", status: "active" } };
const outsideRoom: ConversationFacts = { personal: false, membership: null };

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
