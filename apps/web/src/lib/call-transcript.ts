import type { RoomEvent } from "@agora/contracts";

export type CallUtterance = Extract<RoomEvent, { type: "call.utterance" }>;

/**
 * #1043: the lines spoken in a call, one card for each run of them: consecutive `call.utterance` events of the same
 * call. Anything else between them (an agent's reply, a message) starts a new card after it. `groups` maps the seq of
 * the first line of each card to all its lines; `continued` holds the seqs of the other lines, drawn in that card.
 */
export function transcriptGroups(events: readonly RoomEvent[]) {
  const groups = new Map<number, CallUtterance[]>();
  const continued = new Set<number>();
  let current: CallUtterance[] | null = null;
  for (const event of events) {
    if (event.type !== "call.utterance") {
      current = null;
      continue;
    }
    if (current !== null && current[0]?.payload.callId === event.payload.callId) {
      current.push(event);
      continued.add(event.seq);
      continue;
    }
    current = [event];
    groups.set(event.seq, current);
  }
  return { groups, continued };
}
