import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/** ADR-0086: the facts of a Room that may be a personal conversation. */
export type ConversationFacts = RoomAccessFacts & { personal: boolean };

const isOwnerOf = (facts: ConversationFacts) => facts.membership?.status === "active";

/**
 * ADR-0086: whether the Room is there at all for the person. Every Room of the workspace is, whoever may then act in
 * it; a personal conversation is there only for its owner, its one active member. For anyone else, an Owner of the
 * workspace included, it reads as one that does not exist.
 */
export function canSeeRoom(_actor: AuthContext, facts: ConversationFacts): boolean {
  return !facts.personal || isOwnerOf(facts);
}

/** ADR-0086: whether the person opens the personal conversation and lists it among theirs: only its owner. */
export function canReadConversation(_actor: AuthContext, facts: ConversationFacts): boolean {
  return facts.personal && isOwnerOf(facts);
}

/**
 * ADR-0086: whether the person renames or deletes the personal conversation: only its owner. Leaving it is not a way
 * to end it: deleting is.
 */
export function canChangeConversation(_actor: AuthContext, facts: ConversationFacts): boolean {
  return facts.personal && isOwnerOf(facts);
}
