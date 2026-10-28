import type { RoomEvent } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, fetchCitationStates } from "@/lib/api.ts";
import type { CitationState } from "@/lib/citations.ts";
import { useReadSignal } from "./use-read-signal.ts";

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
  const readSignal = useReadSignal(client, roomId);
  const [states, setStates] = useState<ReadonlyMap<number, ReadonlyMap<number, CitationState>>>(new Map());
  const asked = useRef(new Map<number, AbortSignal>());

  const cited = events
    .filter((event) => event.type === "message.posted" && (event.payload.citations?.length ?? 0) > 0)
    .map((event) => event.seq);
  // The last seq goes in the key too: after a failed reading the same replies are unasked again, and only a key that
  // moves with the log runs the effect once more.
  const key = cited.length === 0 ? "" : `${events.at(-1)?.seq ?? 0}:${cited.join(",")}`;

  useEffect(() => {
    const signal = readSignal();
    // A cancelled reading does not deduplicate its replacement, including StrictMode's effect restart.
    const listed = key === "" ? [] : (key.split(":")[1] ?? "").split(",").map(Number);
    const seqs = listed.filter((seq) => !asked.current.has(seq) || asked.current.get(seq)?.aborted);
    for (const seq of seqs) asked.current.set(seq, signal);
    for (let start = 0; start < seqs.length; start += PAGE) {
      const page = seqs.slice(start, start + PAGE);
      void fetchCitationStates(client, roomId, page, signal).then((result) => {
        if (signal.aborted) return;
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
  }, [client, roomId, key, readSignal]);

  return states;
}
