// #1414 (ADR-0174): the activation signals of a workspace, decided from the Runs people asked for (not a Routine, not
// an agent) that were answered. Pure: the sweep reads the facts and writes the signal once.

/** A Run a person asked for, answered with a post in the Room. */
export type AnsweredRun = { requestedAt: Date; answeredAt: Date; requestedBy: string };

const DAY_MS = 24 * 60 * 60_000;
/** The window of "activated", from the workspace's creation. */
export const ACTIVATION_WINDOW_MS = 7 * DAY_MS;
const MIN_RUNS = 5;
const MIN_DAYS = 2;

/**
 * Activated: within the first 7 days, 5 or more answered Runs asked for by people, on 2 or more UTC days, and a second
 * person who asked for one of them, or a source connected (a Tool or a knowledge Connection).
 */
export function isActivated(input: { createdAt: Date; runs: AnsweredRun[]; hasSource: boolean }): boolean {
  const end = input.createdAt.getTime() + ACTIVATION_WINDOW_MS;
  const within = input.runs.filter((run) => run.requestedAt.getTime() < end);
  if (within.length < MIN_RUNS) return false;
  const days = new Set(within.map((run) => run.requestedAt.toISOString().slice(0, 10)));
  if (days.size < MIN_DAYS) return false;
  const people = new Set(within.map((run) => run.requestedBy));
  return people.size > 1 || input.hasSource;
}

/** The first value: the earliest answer to a Run a person asked for, in whole seconds since the workspace's creation. */
export function firstValueOf(input: { createdAt: Date; runs: AnsweredRun[] }): { seconds: number } | null {
  const first = Math.min(...input.runs.map((run) => run.answeredAt.getTime()));
  if (!Number.isFinite(first)) return null;
  return { seconds: Math.max(0, Math.round((first - input.createdAt.getTime()) / 1_000)) };
}
