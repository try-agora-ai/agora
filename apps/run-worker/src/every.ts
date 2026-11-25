import { errorFields, type Logger } from "@agora/domain";

/** What a sweep found, as counts for its line; never content (ADR-0014). */
type SweepCounts = Record<string, number | null>;

export type EveryOptions = {
  everyMs: number;
  /**
   * #1383: the wait before the first sweep after the start, the interval when absent. A sweep whose interval is long
   * (the hourly credit sweep) runs soon after each start, so a worker restarted more often than the interval still
   * sweeps; the sweep itself must be safe to run twice in a row.
   */
  firstAfterMs?: number;
  /**
   * #1383: the line logged after each sweep that did not throw, with its duration and the counts the sweep returns,
   * also when it found nothing to do: a sweep that runs is told from one that never does. Counts only, never content.
   */
  ran?: string;
  /** The line logged when a sweep throws; the next sweep still runs. */
  failure: string;
};

/** Runs `sweep` every `everyMs`, one at a time: a slow sweep delays the next one instead of overlapping it. */
export function every(
  logger: Logger,
  options: EveryOptions,
  sweep: (() => Promise<void>) | (() => Promise<SweepCounts>),
): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const next = (afterMs: number) => {
    timer = setTimeout(async () => {
      const started = performance.now();
      try {
        const counts: SweepCounts | undefined = (await sweep()) ?? undefined;
        if (options.ran) logger.info(options.ran, { ...counts, durationMs: Math.round(performance.now() - started) });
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
