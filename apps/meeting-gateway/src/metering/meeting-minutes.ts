import type { MeetingGatewayUsageBody } from "@agora/contracts";

// #1339 (ADR-0155): the time the gateway is in a meeting, by the minute (UTC): one browser per meeting is what it
// costs. Milliseconds only.

type Minute = MeetingGatewayUsageBody["windows"][number];

const MINUTE_MS = 60_000;

export type MeetingMinutes = {
  /** In the meeting from `at`. */
  start(at: number): void;
  /** Out of the meeting at `at`. */
  stop(at: number): void;
  /** The minutes ended by `at`, taken out; with `all`, the one under way too. */
  take(at: number, all: boolean): Minute[];
};

export function meetingMinutes(): MeetingMinutes {
  const minutes = new Map<number, number>();
  let since: number | null = null;

  function span(from: number, to: number) {
    let at = from;
    while (at < to) {
      const start = Math.floor(at / MINUTE_MS) * MINUTE_MS;
      const end = Math.min(to, start + MINUTE_MS);
      minutes.set(start, Math.min(MINUTE_MS, (minutes.get(start) ?? 0) + (end - at)));
      at = end;
    }
  }

  return {
    start(at) {
      since ??= at;
    },
    stop(at) {
      if (since === null) return;
      span(since, at);
      since = null;
    },
    take(at, all) {
      if (since !== null) {
        span(since, at);
        since = at;
      }
      const taken: Minute[] = [];
      for (const [start, ms] of [...minutes].sort(([a], [b]) => a - b)) {
        if (!all && start + MINUTE_MS > at) continue;
        minutes.delete(start);
        if (ms > 0) taken.push({ windowStart: new Date(start).toISOString(), ms: Math.round(ms) });
      }
      return taken;
    },
  };
}
