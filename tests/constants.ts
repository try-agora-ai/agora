/** How many Vitest workers run in parallel; each one has its own database. */
export const WORKERS = 4;

export const workerIds = (): number[] => Array.from({ length: WORKERS }, (_, index) => index + 1);

// `scope` is the name of the package under test: two packages never share a test database.
export const testDbPrefix = (scope: string): string => `agora_test_${scope}_`;
export const templateDb = (scope: string): string => `${testDbPrefix(scope)}template`;
export const workerDb = (scope: string, workerId: number): string => `${testDbPrefix(scope)}w${workerId}`;
export const scratchDb = (scope: string, workerId: number): string => `${testDbPrefix(scope)}w${workerId}_scratch`;
export const redisPrefix = (scope: string, workerId: number): string => `test:${scope}:w${workerId}:`;
