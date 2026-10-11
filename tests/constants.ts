/** How many Vitest workers run in parallel; each one has its own database. */
export const WORKERS = 4;

export const workerIds = (): number[] => Array.from({ length: WORKERS }, (_, index) => index + 1);

// `scope` is the name of the package under test: two packages never share a test database.
export const templateDb = (scope: string): string => `agora_test_${scope}_template`;
export const workerDb = (scope: string, workerId: number): string => `agora_test_${scope}_w${workerId}`;
export const scratchDb = (scope: string, workerId: number): string => `agora_test_${scope}_w${workerId}_scratch`;
export const redisPrefix = (scope: string, workerId: number): string => `test:${scope}:w${workerId}:`;
