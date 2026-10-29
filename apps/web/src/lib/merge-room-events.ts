import type { RoomEvent } from "@agora/contracts";

/** Adds events to a list kept in ascending seq, once each: the order is the Room's, never the browser's clock. */
export function mergeRoomEvents(current: RoomEvent[], incoming: RoomEvent[]): RoomEvent[] {
  let last = current.at(-1)?.seq ?? 0;
  const appendOnly = incoming.every((event) => {
    const newer = event.seq > last;
    last = event.seq;
    return newer;
  });
  if (appendOnly) return current.concat(incoming);
  const bySeq = new Map(current.map((event) => [event.seq, event]));
  for (const event of incoming) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}
