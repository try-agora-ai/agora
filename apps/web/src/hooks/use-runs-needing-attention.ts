import type { RoomEvent, RunsNeedingAttentionResponse } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { lastPermissionChange } from "@/hooks/use-room-permissions.ts";
import { type ApiClient, dismissRun, fetchRunsNeedingAttention, retryRun } from "@/lib/api.ts";

/**
 * A run that stopped at a limit or failed (#20), or was cancelled before writing anything (#37), and whose line the
 * Room shows until it is dismissed, with what the person may do with it as the API decides (#632). #1158: or a run a
 * person stopped, which the stop's line offers to try again until a run repeats it.
 */
export type RunNeedingAttention = RunsNeedingAttentionResponse["runs"][number];

/** A line as the log tells it, before the list says what the person may do with it. */
type Line<Run = RunNeedingAttention> = Run extends unknown
  ? Omit<Run, "canDismiss" | "canRetry" | "canSeeRun" | "canEditAgent">
  : never;

type Options = { client: ApiClient; roomId: string; userId: string; events: RoomEvent[] };

/** Reads the Room's list and hands `answer` its runs, or null when it failed; the cleanup drops a later answer. */
function readList(client: ApiClient, roomId: string, answer: (runs: RunNeedingAttention[] | null) => void) {
  const controller = new AbortController();
  let current = true;
  void fetchRunsNeedingAttention(client, roomId, controller.signal).then((result) => {
    // Without the list the Room still shows the runs of its log, with nothing to do on them.
    if (current) answer(result.ok ? result.value.runs : null);
  });
  return () => {
    controller.abort();
    current = false;
  };
}

/**
 * The runs of the Room whose line it shows (#20): those the API lists when the Room opens, older than the page of
 * the log, and those that stop or fail in the log after, less every one the log says was dismissed or launched again
 * (#233). Both reads only add runs and dismissals, so their order does not matter. `dismiss` and `retry` take the
 * line away at once, so a second click finds nothing to click, and put it back only if the API refused.
 *
 * #632: whether the person may dismiss a line or try it again, and #648 open its run in Runs or edit its agent, comes
 * only from the API's list, never from roles here.
 * After the first answer, the list is read again when the log brings a line it did not have, a change of the
 * person's role in the Room newer than the log at that answer, or, while a line offers no Try again, a run that ends
 * after the log loaded (ADR-0097); until then such a line offers neither. Opening the
 * Room reads it once (#470).
 */
export function useRunsNeedingAttention({ client, roomId, userId, events }: Options) {
  const [listed, setListed] = useState<RunNeedingAttention[]>([]);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  // #485: the Dismiss or Try again that did not go through, by run, so its line says so when it comes back.
  const [failed, setFailed] = useState<ReadonlyMap<string, "dismiss" | "retry">>(new Map());

  // #233: the queued state of a run launched again by "Try again" takes the line of the run it repeats away.
  const dismissed = new Set(
    events.flatMap((event) => {
      if (event.type === "run.dismissed") return [event.payload.runId];
      if (event.type === "run.state_changed" && event.payload.status === "queued" && event.payload.retryOf) {
        return [event.payload.retryOf];
      }
      return [];
    }),
  );
  const byRun = new Map<string, Line>(listed.map((run) => [run.runId, run]));
  for (const event of events) {
    if (event.type !== "run.state_changed") continue;
    const { payload } = event;
    if (payload.status === "limit_reached" || payload.status === "failed") byRun.set(payload.runId, payload);
    // #37: a cancelled run that posted its text has the notice in its message, and no line.
    if (payload.status === "cancelled" && payload.reason === "nothing_posted") {
      byRun.set(payload.runId, { ...payload, reason: payload.reason });
    }
    // #1158: a run a person stopped is tried again from the stop's line, until a run repeats it.
    if (payload.status === "cancelled" && (payload.reason === "stopped" || payload.reason === "removed_from_queue")) {
      byRun.set(payload.runId, { ...payload, reason: payload.reason });
    }
  }
  const allowed = new Map(listed.map((run) => [run.runId, run]));
  const runs = [...byRun.values()]
    .filter((run) => !dismissed.has(run.runId) && !leaving.has(run.runId))
    .map((run) => ({
      ...run,
      canDismiss: allowed.get(run.runId)?.canDismiss ?? false,
      canRetry: allowed.get(run.runId)?.canRetry ?? false,
      canSeeRun: allowed.get(run.runId)?.canSeeRun ?? false,
      canEditAgent: allowed.get(run.runId)?.canEditAgent ?? false,
      failed: failed.get(run.runId),
    }));
  const unlisted = runs
    .filter((run) => !allowed.has(run.runId))
    .map((run) => run.runId)
    .join(" ");
  const ownChange = lastPermissionChange(events, userId);
  // ADR-0097: a personal conversation offers Try again only once no run is at work there, which the API decides: a run
  // that ends after the log was loaded may free a line the list withheld, so the list is read again (#1158 review).
  // By the newest end in the log, not by having seen the run at work, which may be on a page not loaded; an older
  // page brings only older seqs, and never reads it again.
  const withheld = listed.some((run) => !run.canRetry);
  const newestEnd = Math.max(
    0,
    ...events.flatMap((event) =>
      event.type === "run.state_changed" && !["queued", "working", "awaiting_approval"].includes(event.payload.status)
        ? [event.seq]
        : [],
    ),
  );
  const logLoaded = events.length > 0;
  // The newest end the list was read after, or the newest seq as the log loaded; null before the log loads.
  const endKnown = useRef<number | null>(null);

  const lastSeq = useRef(0);
  lastSeq.current = events.at(-1)?.seq ?? 0;
  // The seq of the log when the first answer came, null until then: what the log held then, the answer knew.
  const [answeredAt, setAnsweredAt] = useState<number | null>(null);

  useEffect(
    () =>
      readList(client, roomId, (runs) => {
        if (runs) setListed(runs);
        setAnsweredAt(lastSeq.current);
      }),
    [client, roomId],
  );
  useEffect(() => {
    if (answeredAt === null) return;
    if (unlisted === "" && (ownChange === undefined || ownChange <= answeredAt)) return;
    return readList(client, roomId, (runs) => runs && setListed(runs));
  }, [client, roomId, answeredAt, unlisted, ownChange]);
  useEffect(() => {
    if (!logLoaded) return;
    if (endKnown.current === null) {
      // The newest seq of the log as it loaded, end or not: every end on an older page is older than it.
      endKnown.current = Math.max(newestEnd, lastSeq.current);
      return;
    }
    if (newestEnd <= endKnown.current || answeredAt === null) return;
    endKnown.current = newestEnd;
    if (!withheld) return;
    return readList(client, roomId, (runs) => runs && setListed(runs));
  }, [client, roomId, logLoaded, newestEnd, withheld, answeredAt]);

  async function takeAway(runId: string, action: "dismiss" | "retry", ask: () => Promise<boolean>) {
    setLeaving((now) => new Set(now).add(runId));
    setFailed((now) => {
      const next = new Map(now);
      next.delete(runId);
      return next;
    });
    if (await ask()) return;
    setFailed((now) => new Map(now).set(runId, action));
    setLeaving((now) => {
      const next = new Set(now);
      next.delete(runId);
      return next;
    });
  }

  const dismiss = (runId: string) =>
    takeAway(runId, "dismiss", () => dismissRun(client, roomId, runId, crypto.randomUUID()));
  const retry = (runId: string) => takeAway(runId, "retry", () => retryRun(client, roomId, runId));

  return { runs, dismiss, retry };
}
