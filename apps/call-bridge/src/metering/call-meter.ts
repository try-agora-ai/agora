import type { BridgeUsageBody } from "@agora/contracts";

// #1339 (ADR-0155): what a call uses, measured by the bridge by the minute (UTC): each person's audio sent to the
// transcription, each agent's reply said by the pipeline, and the time each agent's speech-to-speech session is open.
// Ids and milliseconds only, never audio or text (ADR-0014).

export type MeteredMinute = BridgeUsageBody["windows"][number];
type Source = MeteredMinute["source"];

const MINUTE_MS = 60_000;

export type CallMeter = {
  /** `ms` of audio of `participant` (`user_…`, `agent_…` or `call_…`), counted in the minute of `at`. */
  add(source: Source, participant: string, ms: number, at: number): void;
  /** A stretch of `participant`'s use begins (a voice session opened); it counts until `stop`. */
  start(source: Source, participant: string, at: number): void;
  stop(source: Source, participant: string, at: number): void;
  /**
   * The minutes ended by `at`, taken out of the meter; with `all`, every minute, the one under way too, and the open
   * stretches are counted to `at`.
   */
  take(at: number, all: boolean): MeteredMinute[];
};

export function createCallMeter(): CallMeter {
  /** Milliseconds by minute, source and participant. */
  const minutes = new Map<string, MeteredMinute & { start: number }>();
  /** The open stretches, by source and participant: since when they were counted. */
  const open = new Map<string, { source: Source; participant: string; since: number }>();

  function count(source: Source, participant: string, ms: number, at: number) {
    if (ms <= 0) return;
    const start = Math.floor(at / MINUTE_MS) * MINUTE_MS;
    const key = `${start}|${source}|${participant}`;
    const minute = minutes.get(key) ?? {
      source,
      participant,
      windowStart: new Date(start).toISOString(),
      ms: 0,
      start,
    };
    // A minute holds a minute at most: audio that waited for its session counts where it was sent.
    minute.ms = Math.min(MINUTE_MS, minute.ms + Math.round(ms));
    minutes.set(key, minute);
  }

  /** Counts [from, to) into each minute it spans. */
  function span(source: Source, participant: string, from: number, to: number) {
    let at = from;
    while (at < to) {
      const end = Math.min(to, (Math.floor(at / MINUTE_MS) + 1) * MINUTE_MS);
      count(source, participant, end - at, at);
      at = end;
    }
  }

  return {
    add: count,
    start(source, participant, at) {
      const key = `${source}|${participant}`;
      if (!open.has(key)) open.set(key, { source, participant, since: at });
    },
    stop(source, participant, at) {
      const key = `${source}|${participant}`;
      const stretch = open.get(key);
      if (stretch === undefined) return;
      open.delete(key);
      span(source, participant, stretch.since, at);
    },
    take(at, all) {
      // The open stretches count up to now, and go on from it.
      for (const stretch of open.values()) {
        span(stretch.source, stretch.participant, stretch.since, at);
        stretch.since = at;
      }
      const taken: MeteredMinute[] = [];
      for (const [key, minute] of minutes) {
        if (!all && minute.start + MINUTE_MS > at) continue;
        minutes.delete(key);
        const { start: _start, ...window } = minute;
        taken.push(window);
      }
      return taken;
    },
  };
}
