import { errorFields, type Logger } from "@agora/domain";

export type EveryOptions = {
  everyMs: number;
  /**
   * #1383: the wait before the first sweep after the start, the interval when absent. A sweep whose interval is long
   * (the hourly credit sweep) runs soon after each start, so a worker restarted more often than the interval still
   * sweeps; the sweep itself must be safe to run twice in a row.
   */
  firstAfterMs?: number;
  /** The line logged when a sweep throws; the next sweep still runs. */
  failure: string;
};

/** Runs `sweep` every `everyMs`, one at a time: a slow sweep delays the next one instead of overlapping it. */
export function every(logger: Logger, options: EveryOptions, sweep: () => Promise<void>): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const next = (afterMs: number) => {
    timer = setTimeout(async () => {
      try {
        await sweep();
      } catch (error) {
        logger.error(options.failure, errorFields(error));
      }
      if (!stopped) next(options.everyMs);
    }, afterMs);
  };
  next(options.firstAfterMs ?? options.everyMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
