import type { RoomKind } from "./can-read-conversation.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * ADR-0122: whether a person's message that calls an agent working in the Room goes into that run at its next step (a
 * steer) instead of queueing a run of its own. Only in a Room, never in a personal conversation nor, for now, in a
 * direct message (ADR-0135), which has no agent (ADR-0097 keeps one
 * run at a time there), and only from an active member, who could have stopped the run (ADR-0071) and posted the
 * message: the same people, whoever asked for the run. Whether the run still reads it is its state's, under the
 * Room's lock.
 */
export function canSteerRun(facts: RoomAccessFacts & { kind: RoomKind }): boolean {
  return facts.kind === "room" && facts.membership?.status === "active";
}
