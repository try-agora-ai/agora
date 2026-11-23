import type { CallPlatform, RoomEvent } from "@agora/contracts";

/**
 * #1043: what the chat shows of one call: how many lines were spoken in it, and whether it is still going on. #1293:
 * where it happens, from its `call.started`; null while that start is in an older page not yet loaded.
 */
export type CallCard = { callId: string; platform: CallPlatform | null; lines: number; live: boolean };

/**
 * #1043: one card per call in the chat, in place of its lines, which are read in Meetings. The card stands where the
 * call started (its `call.started`) or, while that is in an older page not yet loaded, at the first of its lines that
 * is. Returns the cards by the seq they stand at; every other `call.utterance` is not drawn. A call is live until its
 * `call.ended`, which comes after all its lines, so once the card's place is loaded its count and state are whole.
 */
export function callCards(events: readonly RoomEvent[]): Map<number, CallCard> {
  const byCall = new Map<string, CallCard>();
  const cards = new Map<number, CallCard>();
  for (const event of events) {
    if (event.type !== "call.started" && event.type !== "call.utterance" && event.type !== "call.ended") continue;
    let card = byCall.get(event.payload.callId);
    if (card === undefined) {
      card = { callId: event.payload.callId, platform: null, lines: 0, live: true };
      byCall.set(card.callId, card);
      if (event.type !== "call.ended") cards.set(event.seq, card);
    }
    if (event.type === "call.started") card.platform = event.payload.platform;
    if (event.type === "call.utterance") card.lines += 1;
    if (event.type === "call.ended") card.live = false;
  }
  return cards;
}
