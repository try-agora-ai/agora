import { errorFields } from "@agora/domain/logger";
import { type BridgeDeps, type CallSession, startCallSession } from "./call-session.ts";
import { type CallMeter, createCallMeter } from "./metering/call-meter.ts";
import { createUsageReporter, type UsageReporter } from "./metering/usage-reporter.ts";
import { AgoraApiError } from "./ports/agora-api.ts";

/**
 * A call whose session ended on its own (its room closed, an agent was taken out) is joined again after this, and the
 * agents of a session that could not enter are tried again as often.
 */
const REJOIN_AFTER_MS = 10_000;

export type Bridge = {
  /** Looks at the calls going on: enters the new ones and leaves the ones that ended. */
  reconcile(): Promise<void>;
  /** Leaves every call, and waits until the bridge is out of all of them. */
  stop(): Promise<void>;
};

/**
 * #1216 (ADR-0140): the call's voice bridge, one process for every call: each call has a session of its own, with all
 * of its agents in it. The API is the only source of which calls are going on; the bridge keeps nothing, so starting
 * again is entering again. The people's call does not depend on it: they talk to the media server directly.
 */
export function createBridge(deps: BridgeDeps): Bridge {
  const sessions = new Map<string, CallSession>();
  /** When a call whose session ended on its own may be joined again. */
  const rejoinAt = new Map<string, number>();
  /** When the agents of a call's session that are not in it are tried again. */
  const retryAt = new Map<string, number>();
  let stopping = false;
  /**
   * #1339 (ADR-0153): each call's usage, kept across its sessions (an agent taken out and brought back in the same
   * minute counts once), until the call is gone and its last minutes reported.
   */
  const usage = new Map<string, { meter: CallMeter; reporter: UsageReporter }>();

  function usageOf(callId: string) {
    const known = usage.get(callId);
    if (known !== undefined) return known;
    const meter = createCallMeter();
    const reporter = createUsageReporter({
      api: deps.api,
      callId,
      meter,
      logger: deps.logger,
      now: deps.now,
      // Out of credits (ADR-0153): the agents leave and the listening stops; the next join brings none in.
      onLeave: () => sessions.get(callId)?.stop(),
    });
    const created = { meter, reporter };
    usage.set(callId, created);
    return created;
  }

  /** The ended minutes of each call; for a call gone, every minute, and it is forgotten once all were taken. */
  function report(going: Set<string>) {
    for (const [callId, { reporter }] of usage) {
      const gone = !going.has(callId) && !sessions.has(callId);
      void reporter.flush(gone).then(() => {
        if (gone && reporter.pending() === 0 && !sessions.has(callId)) usage.delete(callId);
      });
    }
  }

  return {
    async reconcile() {
      if (stopping) return;
      let calls: string[];
      try {
        calls = await deps.api.listCalls();
      } catch (error) {
        deps.logger.warn("call bridge could not list calls", {
          ...errorFields(error),
          ...(error instanceof AgoraApiError ? { status: error.status } : {}),
        });
        return;
      }
      const now = deps.now();
      const going = new Set(calls);
      for (const [callId, session] of sessions) if (!going.has(callId)) session.stop();
      for (const callId of rejoinAt.keys()) if (!going.has(callId)) rejoinAt.delete(callId);
      for (const callId of calls) {
        const running = sessions.get(callId);
        if (running !== undefined) {
          if ((retryAt.get(callId) ?? 0) <= now) {
            retryAt.set(callId, now + REJOIN_AFTER_MS);
            running.retry();
          }
          continue;
        }
        if ((rejoinAt.get(callId) ?? 0) > now) continue;
        const session = startCallSession({ ...deps, meter: usageOf(callId).meter }, callId);
        sessions.set(callId, session);
        retryAt.set(callId, now + REJOIN_AFTER_MS);
        void session.done.then(() => {
          sessions.delete(callId);
          retryAt.delete(callId);
          rejoinAt.set(callId, deps.now() + REJOIN_AFTER_MS);
        });
      }
      report(going);
    },
    async stop() {
      stopping = true;
      const all = [...sessions.values()];
      for (const session of all) session.stop();
      await Promise.all(all.map((session) => session.done));
      // #1339: the last minutes of every call, once; what fails to go is logged as not reported.
      await Promise.all([...usage.values()].map(({ reporter }) => reporter.flush(true)));
    },
  };
}
