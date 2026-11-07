import { expect, it, vi } from "vitest";
import { ownTimers } from "@/testing/own-timers.ts";
import { createApiClient, fetchMe, signOut } from "./api.ts";

// fails if: only waiting for headers is bounded, leaving a stalled JSON body loading forever
it("a deadline aborts a response whose headers arrived but whose body never finishes", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | null | undefined;
  const client = createApiClient({
    fetch: async (_input, init) => {
      signal = init?.signal;
      return new Response(new ReadableStream());
    },
  });
  try {
    let answer: unknown = "waiting";
    const done = fetchMe(client).then((result) => {
      answer = result;
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(answer).toEqual({ ok: false, failure: "unreachable" });
    expect(signal?.aborted).toBe(true);
    await done;
  } finally {
    vi.useRealTimers();
  }
});

// fails if: a completed read leaves a deadline armed, or deadlines are imposed on writes
it("completion clears the read deadline and writes keep their existing request semantics", async () => {
  vi.useFakeTimers();
  const signals: Array<AbortSignal | null | undefined> = [];
  const client = createApiClient({
    fetch: async (_input, init) => {
      signals.push(init?.signal);
      return new Response(null, { status: 204 });
    },
  });
  const timers = ownTimers();
  try {
    await timers.run(async () => {
      await fetchMe(client);
      await signOut(client);
    });
    expect(timers.scheduled()).toEqual([15_000]);
    expect(timers.pending()).toBe(0);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signals[0]?.aborted).toBe(false);
    expect(signals[1]).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
