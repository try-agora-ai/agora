import type { RoomEvent } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, fetchRoomEvents } from "@/lib/api.ts";

/** Count messages, rather than seqs: membership, approvals and run states also occupy the Room's log. */
export function useReplyCounts(client: ApiClient, roomId: string, events: RoomEvent[]) {
  const [earlier, setEarlier] = useState<RoomEvent[]>([]);
  const [retry, setRetry] = useState(0);
  const known = new Map([...earlier, ...events].map((event) => [event.seq, event]));
  const counts = new Map<number, number>();
  const missing: Array<{ after: number; before: number }> = [];
  for (const event of events) {
    if (event.type !== "message.posted" || event.payload.replyToSeq === undefined) continue;
    const after = event.payload.replyToSeq;
    const between = [...known.values()].filter((candidate) => candidate.seq > after && candidate.seq < event.seq);
    if (between.length === event.seq - after - 1) {
      counts.set(event.seq, between.filter((candidate) => candidate.type === "message.posted").length);
    } else missing.push({ after, before: event.seq });
  }
  const key = JSON.stringify(missing);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ranges: typeof missing = JSON.parse(key);
    if (ranges.length === 0) return;
    void (async () => {
      const fetched: RoomEvent[] = [];
      for (const range of ranges) {
        let after = range.after;
        while (after < range.before - 1 && current) {
          const page = await fetchRoomEvents(
            client,
            roomId,
            { after, before: range.before, limit: 200 },
            controller.signal,
          );
          if (!current) return;
          const last = page.ok ? page.value.events.at(-1)?.seq : undefined;
          if (!page.ok || last === undefined || last <= after) {
            timer = setTimeout(() => setRetry((value) => value + 1), 5_000);
            return;
          }
          fetched.push(...page.value.events);
          after = last;
        }
      }
      if (current)
        setEarlier((previous) => [...new Map([...previous, ...fetched].map((event) => [event.seq, event])).values()]);
    })();
    return () => {
      controller.abort();
      current = false;
      clearTimeout(timer);
    };
  }, [client, roomId, key, retry]);
  return counts;
}
