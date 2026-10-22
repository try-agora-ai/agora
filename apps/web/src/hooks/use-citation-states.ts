import type { RoomEvent } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, fetchCitationStates } from "@/lib/api.ts";
import type { CitationState } from "@/lib/citations.ts";

type Options = { client: ApiClient; roomId: string; events: RoomEvent[] };

// The API reads at most a page of the log at a time.
const PAGE = 50;

/**
 * #285: what the citations of the agents' replies in the log are now, by seq and number: where each document is, and
 * whether it left its source. Each reply is asked once, when it first shows, a page of replies per call; the log
 * itself never changes. Without an answer the citations read as they were posted, and the next change of the log asks
 * again.
 */
export function useCitationStates({ client, roomId, events }: Options) {
  const [states, setStates] = useState<ReadonlyMap<number, ReadonlyMap<number, CitationState>>>(new Map());
  const asked = useRef(new Set<number>());

  const cited = events
    .filter((event) => event.type === "message.posted" && (event.payload.citations?.length ?? 0) > 0)
    .map((event) => event.seq);
  const unasked = cited.filter((seq) => !asked.current.has(seq));
  // The last seq goes in the key too: after a failed reading the same replies are unasked again, and only a key that
  // moves with the log runs the effect once more.
  const key = unasked.length === 0 ? "" : `${events.at(-1)?.seq ?? 0}:${unasked.join(",")}`;

  useEffect(() => {
    // A second run of the same effect (React's development mode) finds them asked and asks nothing.
    const listed = key === "" ? [] : (key.split(":")[1] ?? "").split(",").map(Number);
    const seqs = listed.filter((seq) => !asked.current.has(seq));
    for (const seq of seqs) asked.current.add(seq);
    for (let start = 0; start < seqs.length; start += PAGE) {
      const page = seqs.slice(start, start + PAGE);
      void fetchCitationStates(client, roomId, page).then((result) => {
        if (!result.ok) {
          for (const seq of page) asked.current.delete(seq);
          return;
        }
        setStates((known) => {
          const next = new Map(known);
          for (const message of result.value.messages) {
            next.set(message.seq, new Map(message.citations.map((citation) => [citation.number, citation])));
          }
          return next;
        });
      });
    }
  }, [client, roomId, key]);

  return states;
}
