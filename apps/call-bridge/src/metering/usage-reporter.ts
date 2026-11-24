import { errorFields, type Logger } from "@agora/domain/logger";
import type { AgoraApi } from "../ports/agora-api.ts";
import type { CallMeter, MeteredMinute } from "./call-meter.ts";

// #1339 (ADR-0153): sends a call's minutes to the API as they end. A report that fails keeps its minutes for the next
// one: each minute has a key of its own on the API's side, so sending it again, or out of order, is written once.

/**
 * #1339: with no minute to send, the bridge still asks this often, with an empty report: a call gone quiet after running
 * out of credits hears that its agents must leave.
 */
const ASK_EVERY_MS = 60_000;

/** The most minutes one report carries; the rest go in the next one. */
const MAX_MINUTES_PER_REPORT = 500;

export type UsageReporter = {
  /** Sends the minutes ended by now (every one, with `all`) and the ones a failed report kept. */
  flush(all: boolean): Promise<void>;
  /** The minutes not yet taken by the API: counted, never lost while the bridge lives. */
  pending(): number;
};

export function createUsageReporter(deps: {
  api: AgoraApi;
  callId: string;
  meter: CallMeter;
  logger: Logger;
  now: () => number;
  /** The API answered that the call's agents must be out (out of credits, ADR-0153). */
  onLeave: () => void;
}): UsageReporter {
  let waiting: MeteredMinute[] = [];
  let sending: Promise<void> | null = null;
  let askedAt = deps.now();

  async function send(ask: boolean) {
    let empty = ask;
    while (waiting.length > 0 || empty) {
      empty = false;
      const batch = waiting.slice(0, MAX_MINUTES_PER_REPORT);
      let answer: { leave: boolean } | null;
      try {
        answer = await deps.api.reportUsage(deps.callId, { windows: batch });
      } catch (error) {
        // Kept for the next report; ids and counts only.
        deps.logger.warn("call usage not reported", {
          callId: deps.callId,
          minutes: waiting.length,
          ...errorFields(error),
        });
        return;
      }
      waiting = waiting.slice(batch.length);
      askedAt = deps.now();
      if (answer === null) {
        // The API no longer knows the call: there is nowhere to write its minutes.
        deps.logger.warn("call usage dropped", { callId: deps.callId, minutes: batch.length });
        continue;
      }
      deps.logger.info("call usage reported", {
        callId: deps.callId,
        minutes: batch.length,
        ms: batch.reduce((sum, one) => sum + one.ms, 0),
      });
      if (answer.leave) deps.onLeave();
    }
  }

  return {
    async flush(all) {
      waiting.push(...deps.meter.take(deps.now(), all));
      // One report at a time: the next flush waits for the one under way, then sends what is left.
      while (sending !== null) await sending;
      const ask = !all && waiting.length === 0 && deps.now() - askedAt >= ASK_EVERY_MS;
      if (waiting.length === 0 && !ask) return;
      sending = send(ask).finally(() => {
        sending = null;
      });
      await sending;
    },
    pending: () => waiting.length,
  };
}
