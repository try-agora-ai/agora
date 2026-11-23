import { roomPath } from "./route.ts";

/** #1233: the query of a Room's address that names the message it opens at, by its seq. */
const MESSAGE_PARAM = "message";

/** #1233: the full address of a message: it opens its Room at that message, for whoever can read the Room. */
export function messageLink(roomId: string, seq: number, origin = window.location.origin): string {
  return `${origin}${roomPath(roomId)}?${MESSAGE_PARAM}=${seq}`;
}

/**
 * #1233: the seq a Room's address opens at; `undefined` when it names none. Anything that is not a seq reads as `0`,
 * which no event has (seq starts at 1), so it shows the same "Room not found" as a seq the Room does not have.
 */
export function linkedSeqOf(search: string): number | undefined {
  const value = new URLSearchParams(search).get(MESSAGE_PARAM);
  if (value === null) return undefined;
  return /^[1-9]\d{0,15}$/.test(value) ? Number(value) : 0;
}

/** #1233: whether the Room, whose last seq is `lastSeq`, has the event a link names. */
export const hasLinkedSeq = (seq: number, lastSeq: number) => Number.isSafeInteger(seq) && seq >= 1 && seq <= lastSeq;
