import { createJsonLogger, type Logger } from "../platform/logger.ts";

export type MemoryLogger = Logger & {
  /** Cada linha registrada, já lida do JSON. */
  readonly lines: Array<Record<string, unknown>>;
};

/** Logger real escrevendo em memória, para o teste ler o que foi registrado. */
export function memoryLogger(): MemoryLogger {
  const lines: Array<Record<string, unknown>> = [];
  const logger = createJsonLogger({ level: "debug", write: (line) => lines.push(JSON.parse(line)) });
  return { ...logger, lines };
}
