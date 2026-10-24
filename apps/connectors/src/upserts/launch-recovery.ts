import { errorFields } from "@agora/domain/logger";
import type { Deps } from "../deps.ts";
import { recoverUpsertLaunches } from "./upserts.ts";

/**
 * #325: runs the recovery of upsert launches in this process, a round as it starts, for what a crash left behind, and
 * then one `everyMs` after the end of the last. Every replica runs it; `recoverUpsertLaunches` hands each row to one.
 * `stop` waits for the round under way, so the launcher and the database close after it.
 */
export function startLaunchRecovery(deps: Deps, everyMs: number): { stop(): Promise<void> } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const round = async () => {
    try {
      await recoverUpsertLaunches(deps);
    } catch (error) {
      // The database out of reach: the rows stay as they were, and the next round takes them.
      deps.logger.error("upsert launch recovery failed", errorFields(error));
    }
  };
  const next = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      running = round().then(next);
    }, everyMs);
  };
  let running = round().then(next);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
