import { createJsonLogger, type Logger } from "../platform/logger.ts";

export type MemoryLogger = Logger & {
  /** Each logged line, already parsed from JSON. */
  readonly lines: Array<Record<string, unknown>>;
};

/** Real logger writing to memory, so the test can read what was logged. */
export function memoryLogger(): MemoryLogger {
  const lines: Array<Record<string, unknown>> = [];
  const logger = createJsonLogger({ level: "debug", write: (line) => lines.push(JSON.parse(line)) });
  return { ...logger, lines };
}
