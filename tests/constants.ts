/** Quantos workers do Vitest rodam em paralelo; cada um tem o seu banco. */
export const WORKERS = 4;

export const workerIds = (): number[] => Array.from({ length: WORKERS }, (_, index) => index + 1);

// `scope` é o nome do pacote sob teste: dois pacotes nunca dividem um banco de teste.
export const templateDb = (scope: string): string => `agora_test_${scope}_template`;
export const workerDb = (scope: string, workerId: number): string => `agora_test_${scope}_w${workerId}`;
export const scratchDb = (scope: string, workerId: number): string => `agora_test_${scope}_w${workerId}_scratch`;
export const redisPrefix = (scope: string, workerId: number): string => `test:${scope}:w${workerId}:`;
