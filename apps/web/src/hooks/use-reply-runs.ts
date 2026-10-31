import type { ReplyRunsResponse, RoomEvent } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, fetchReplyRuns } from "@/lib/api.ts";
import { useReadSignal } from "./use-read-signal.ts";

export type ReplyRun = ReplyRunsResponse["replies"][number];

type Options = { client: ApiClient; roomId: string; events: RoomEvent[] };

// The API reads at most a page of the log at a time.
const PAGE = 50;

/**
 * #666: the run behind each agent's reply in the log, by seq: how long it took, how many steps, and whether the reader
 * may open it in Runs. Each reply is asked once, when it first shows, a page per call, as the citations are (#285);
 * a run that ended does not change. Without an answer the reply shows no duration, and the next change of the log asks
 * again.
 */
export function useReplyRuns({ client, roomId, events }: Options) {
  const readSignal = useReadSignal(client, roomId);
  const [runs, setRuns] = useState<ReadonlyMap<number, ReplyRun>>(new Map());
  const asked = useRef(new Map<number, AbortSignal>());

  const replies = events
    .filter((event) => event.type === "message.posted" && event.author.type === "agent")
    .map((event) => event.seq);
  // The last seq goes in the key too, so a failed reading is asked again on the next change of the log.
  const key = replies.length === 0 ? "" : `${events.at(-1)?.seq ?? 0}:${replies.join(",")}`;

  useEffect(() => {
    const signal = readSignal();
    // A cancelled reading does not deduplicate its replacement, including StrictMode's effect restart.
    const listed = key === "" ? [] : (key.split(":")[1] ?? "").split(",").map(Number);
    const seqs = listed.filter((seq) => !asked.current.has(seq) || asked.current.get(seq)?.aborted);
    for (const seq of seqs) asked.current.set(seq, signal);
    for (let start = 0; start < seqs.length; start += PAGE) {
      const page = seqs.slice(start, start + PAGE);
      void fetchReplyRuns(client, roomId, page, signal).then((result) => {
        if (signal.aborted) return;
        if (!result.ok) {
          for (const seq of page) asked.current.delete(seq);
          return;
        }
        setRuns((known) => {
          const next = new Map(known);
          for (const reply of result.value.replies) next.set(reply.seq, reply);
          return next;
        });
      });
    }
  }, [client, roomId, key, readSignal]);

  return runs;
}
