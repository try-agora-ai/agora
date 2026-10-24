import type { AuthContext } from "../../platform/auth-context.ts";
import { canReadRoom, type RoomReadFacts } from "./can-read-room.ts";

/**
 * Whether the run of the person who asked for it may still answer in the Room (#19), checked before the model is
 * called and again at the post. #304 (#3, E6): the run acts with the Room's permissions, so someone suspended while
 * it generated still has it answered, though they do not receive the reply; someone removed from the Room does not.
 */
export function canRunAnswerFor(requester: AuthContext, facts: RoomReadFacts): boolean {
  return facts.membership?.status === "suspended" || canReadRoom(requester, facts);
}
