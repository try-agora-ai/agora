import type { RoomEvent, RunsNeedingAttentionResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, dismissRun, fetchRunsNeedingAttention } from "@/lib/api.ts";

/**
 * A run that stopped at a limit or failed (#20), or was cancelled before writing anything (#37), and whose line the
 * Room shows until it is dismissed.
 */
export type RunNeedingAttention = RunsNeedingAttentionResponse["runs"][number];

type Options = { client: ApiClient; roomId: string; events: RoomEvent[] };

/**
 * The runs of the Room whose line it shows (#20): those the API lists when the Room opens, older than the page of
 * the log, and those that stop or fail in the log after, less every one the log says was dismissed. Both reads only
 * add runs and dismissals, so their order does not matter. `dismiss` takes the line away at once and puts it back
 * only if the API refused.
 */
export function useRunsNeedingAttention({ client, roomId, events }: Options) {
  const [listed, setListed] = useState<RunNeedingAttention[]>([]);
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let current = true;
    void fetchRunsNeedingAttention(client, roomId).then((result) => {
      // Without the list the Room still shows the runs of its log; nothing else depends on it.
      if (current && result.ok) setListed(result.value.runs);
    });
    return () => {
      current = false;
    };
  }, [client, roomId]);

  const dismissed = new Set(events.flatMap((event) => (event.type === "run.dismissed" ? [event.payload.runId] : [])));
  const byRun = new Map(listed.map((run) => [run.runId, run]));
  for (const event of events) {
    if (event.type !== "run.state_changed") continue;
    const { payload } = event;
    if (payload.status === "limit_reached" || payload.status === "failed") byRun.set(payload.runId, payload);
    // #37: a cancelled run that posted its text has the notice in its message, and no line.
    if (payload.status === "cancelled" && payload.reason === "nothing_posted") {
      byRun.set(payload.runId, { ...payload, reason: payload.reason });
    }
  }
  const runs = [...byRun.values()].filter((run) => !dismissed.has(run.runId) && !dismissing.has(run.runId));

  async function dismiss(runId: string) {
    setDismissing((now) => new Set(now).add(runId));
    if (await dismissRun(client, roomId, runId, crypto.randomUUID())) return;
    setDismissing((now) => {
      const next = new Set(now);
      next.delete(runId);
      return next;
    });
  }

  return { runs, dismiss };
}
