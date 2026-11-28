import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomKind } from "./can-read-conversation.ts";
import { canReadRoom, type RoomReadFacts } from "./can-read-room.ts";

/**
 * Whether the run of the person who asked for it may still answer in the Room (#19), checked before the model is
 * called and again at the post. #304 (#3, E6): the run acts with the Room's permissions, so someone suspended while
 * it generated still has it answered, though they do not receive the reply; someone removed from the Room does not.
 */
export function canRunAnswerFor(requester: AuthContext, facts: RoomReadFacts): boolean {
  return facts.membership?.status === "suspended" || canReadRoom(requester, facts);
}

/**
 * ADR-0086: Metis belongs only to personal conversations; catalog agents answer in their Rooms. ADR-0169: and in a
 * personal conversation opened with them, where `inRoom` is whether the agent is the conversation's. ADR-0135: no agent
 * answers in a direct message between two people.
 */
export function canAgentAnswer(
  _actor: AuthContext,
  facts: {
    kind: RoomKind;
    origin: string | null;
    inRoom: boolean;
  },
): boolean {
  const byKind: Record<RoomKind, boolean> = {
    personal: facts.origin === "agora" || (facts.origin === "workspace" && facts.inRoom),
    room: facts.origin === "workspace" && facts.inRoom,
    direct: false,
  };
  return byKind[facts.kind];
}
