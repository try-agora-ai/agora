import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * ADR-0117: whether a person's message that calls an agent working in the Room goes into that run at its next step (a
 * steer) instead of queueing a run of its own. Only in a Room, never in a personal conversation (ADR-0097 keeps one
 * run at a time there), and only from an active member, who could have stopped the run (ADR-0071) and posted the
 * message: the same people, whoever asked for the run. Whether the run still reads it is its state's, under the
 * Room's lock.
 */
export function canSteerRun(facts: RoomAccessFacts & { personal: boolean }): boolean {
  return !facts.personal && facts.membership?.status === "active";
}
