import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * ADR-0086, ADR-0135: what a row of `room` is for the product: a Room; a conversation of someone's personal chat; or a
 * direct message between two people. Only a Room is shared with the workspace; the other kinds are there only for
 * their active members.
 */
export type RoomKind = "room" | "personal" | "direct";

/** ADR-0086: the facts of a Room that may be a personal conversation. */
export type ConversationFacts = RoomAccessFacts & { kind: RoomKind };

const isActiveMember = (facts: ConversationFacts) => facts.membership?.status === "active";

/**
 * ADR-0086: whether the Room is there at all for the person. Every Room of the workspace is, whoever may then act in
 * it; a personal conversation is there only for its owner, its one active member, and a direct message only for its
 * two people, its active members (ADR-0135). For anyone else, an Owner or a Manager of the workspace included, either
 * reads as one that does not exist.
 */
export function canSeeRoom(_actor: AuthContext, facts: ConversationFacts): boolean {
  return facts.kind === "room" || isActiveMember(facts);
}

/** ADR-0086: whether the person opens the personal conversation and lists it among theirs: only its owner. */
export function canReadConversation(_actor: AuthContext, facts: ConversationFacts): boolean {
  return facts.kind === "personal" && isActiveMember(facts);
}

/**
 * ADR-0086: whether the person renames or deletes the personal conversation: only its owner. Leaving it is not a way
 * to end it: deleting is.
 */
export function canChangeConversation(_actor: AuthContext, facts: ConversationFacts): boolean {
  return facts.kind === "personal" && isActiveMember(facts);
}

/**
 * ADR-0086: whether the Room takes a change of members at all: nobody enters or leaves a personal conversation, nor
 * changes its owner's role, and it answers as no Room would. ADR-0135: nor a direct message, whose two people are fixed.
 * Who may make the change in a Room is `canManageMembers`.
 */
export function canChangeRoomMembers(_actor: AuthContext, facts: Pick<ConversationFacts, "kind">): boolean {
  return facts.kind === "room";
}

/**
 * ADR-0135: whether the Room takes a change of its own at all: its name and its archive, besides its members (above).
 * A direct message takes none, and answers as no Room would, to its own people too. Who may make the change in a Room
 * is each change's `can` (`canRenameRoom`, `canArchiveRoom`).
 */
export function canChangeRoom(_actor: AuthContext, facts: Pick<ConversationFacts, "kind">): boolean {
  return facts.kind !== "direct";
}
