import type { RoomEvent } from "@agora/contracts";

type Options = {
  /** The events after a seq, one page in ascending seq; `null` when the read failed. */
  fetchAfter: (after: number) => Promise<RoomEvent[] | null>;
  /** Called with events in ascending seq, each once, with no gap after the position. */
  apply: (events: RoomEvent[]) => void;
};

/**
 * Keeps one Room's log contiguous in this tab (#13). `position` is the `last_seen_seq`: the highest seq applied
 * with nothing missing below it. An event at or below it is a duplicate and is dropped; one beyond the next seq
 * reveals a hole, and the missing range is read from the API before anything above it is applied.
 */
export function createRoomSync({ fetchAfter, apply }: Options) {
  let position: number | undefined;
  // Events above the position that wait for the ones before them.
  const waiting = new Map<number, RoomEvent>();
  // One catch-up at a time: events that arrive meanwhile only join `waiting`.
  let running: Promise<void> = Promise.resolve();
  let scheduled: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let replayThrough = 0;

  function flush() {
    const batch = scheduled;
    if (!batch) return;
    scheduled = undefined;
    clearTimeout(quiet);
    clearTimeout(deadline);
    running = running.then(catchUp);
    void running.then(batch.resolve, batch.reject);
  }

  function drain() {
    const ready: RoomEvent[] = [];
    for (let next = waiting.get((position ?? 0) + 1); next; next = waiting.get((position ?? 0) + 1)) {
      waiting.delete(next.seq);
      ready.push(next);
      position = next.seq;
    }
    if (ready.length > 0) apply(ready);
  }

  async function catchUp() {
    drain();
    while (position !== undefined && waiting.size > 0) {
      const page = await fetchAfter(position);
      if (closed) return;
      // A failed read keeps what is waiting; the next event tries again.
      if (!page || page.length === 0) return;
      for (const event of page) if (event.seq > position) waiting.set(event.seq, event);
      drain();
    }
  }

  return {
    /** Where the history loaded over HTTP ends: the events up to here are applied. */
    start(at: number) {
      position = at;
    },
    position: () => position,
    /** ready already carries the replay's last seq; an unknown end still uses the bounded batch timer. */
    replay(through = Number.POSITIVE_INFINITY) {
      replayThrough = through;
    },
    close() {
      closed = true;
      clearTimeout(quiet);
      clearTimeout(deadline);
      waiting.clear();
      scheduled?.resolve();
      scheduled = undefined;
    },
    receive(events: RoomEvent[]): Promise<void> {
      if (closed) return Promise.resolve();
      for (const event of events) if (event.seq > (position ?? 0)) waiting.set(event.seq, event);
      if (replayThrough <= (position ?? 0)) {
        running = running.then(catchUp);
        return running;
      }
      if (!scheduled) {
        scheduled = Promise.withResolvers<void>();
        // #465: a continuous stream must still reach the screen, even without a quiet interval.
        deadline = setTimeout(flush, 50);
      }
      // #465: known replays finish on their last seq, including separate network chunks. Without that hint, group
      // separate SSE tasks by a short quiet interval instead of adding a full animation frame to light replays.
      if (!Number.isFinite(replayThrough)) {
        clearTimeout(quiet);
        quiet = setTimeout(flush, 5);
      }
      const received = scheduled.promise;
      if (events.some((event) => event.seq >= replayThrough)) flush();
      return received;
    },
  };
}
