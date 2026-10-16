import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts, RoomMembershipFact } from "./can-read-room.ts";

/** Whether the person posts a message in the Room: only an active member does; an Owner who only reads it does not (#21). */
export function canPostMessage<F extends RoomAccessFacts>(
  _actor: AuthContext,
  facts: F,
): facts is F & { membership: RoomMembershipFact } {
  return facts.membership?.status === "active";
}
