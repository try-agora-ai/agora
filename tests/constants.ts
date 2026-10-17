/** How many Vitest workers run in parallel; each one has its own database. */
export const WORKERS = 4;

export const workerIds = (): number[] => Array.from({ length: WORKERS }, (_, index) => index + 1);

// `scope` is the name of the package under test and `run` the id of one execution of its tests: neither two packages
// nor two runs of the same package (two worktrees on one Postgres) share a test database or a Redis prefix.
export const testDbPrefix = (scope: string): string => `agora_test_${scope}_`;
export const runDbPrefix = (scope: string, run: string): string => `${testDbPrefix(scope)}${run}_`;
export const templateDb = (scope: string, run: string): string => `${runDbPrefix(scope, run)}template`;
export const workerDb = (scope: string, run: string, workerId: number): string =>
  `${runDbPrefix(scope, run)}w${workerId}`;
export const scratchDb = (scope: string, run: string, workerId: number): string =>
  `${runDbPrefix(scope, run)}w${workerId}_scratch`;
export const redisPrefix = (scope: string, run: string, workerId: number): string =>
  `test:${scope}:${run}:w${workerId}:`;

/** The run a test database of `scope` belongs to, or undefined for a name from before runs had an id. */
export function runOfDatabase(scope: string, database: string): string | undefined {
  const run = database.slice(testDbPrefix(scope).length).split("_")[0] ?? "";
  return /^[0-9a-f]{8}$/.test(run) ? run : undefined;
}
