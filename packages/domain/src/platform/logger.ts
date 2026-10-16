import { findSourceMap } from "node:module";
import { fileURLToPath } from "node:url";

type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

/** One logged event, as `forward` receives it. */
export type LogRecord = { level: LogLevel; time: Date; msg: string; fields: LogFields };

export type Logger = {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Logger that repeats `bindings` on every line (for example, the request id). */
  child(bindings: LogFields): Logger;
};

const order: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type JsonLoggerOptions = {
  level?: LogLevel;
  /** Where each line goes; the default is the process's standard output. */
  write?: (line: string) => void;
  now?: () => Date;
  /** Fields of the moment, read at each line and written first (the trace the line belongs to). */
  context?: () => LogFields;
  /** Receives each written record too, without the `context` fields (the telemetry exports it). */
  forward?: (record: LogRecord) => void;
};

/** One JSON line per event. The content of Room messages never goes in here. */
export function createJsonLogger(options: JsonLoggerOptions = {}): Logger {
  const minimum = order[options.level ?? "info"];
  const write = options.write ?? ((line: string) => void process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const context = options.context ?? (() => ({}));

  const build = (bindings: LogFields): Logger => {
    const log =
      (level: LogLevel) =>
      (msg: string, fields: LogFields = {}) => {
        if (order[level] < minimum) return;
        const time = now();
        const record = { ...bindings, ...fields };
        write(JSON.stringify({ level, time: time.toISOString(), msg, ...context(), ...record }));
        options.forward?.({ level, time, msg, fields: record });
      };
    return {
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
      child: (extra) => build({ ...bindings, ...extra }),
    };
  };
  return build({});
}

function shortErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : undefined;
}

const capturedFrames = new WeakMap<Error, string>();

function formatStackFrame(site: NodeJS.CallSite): string {
  const frame = site.toString();
  if (!process.sourceMapsEnabled) return frame;
  const fileName = site.getFileName();
  const line = site.getLineNumber();
  const column = site.getColumnNumber();
  if (fileName === null || line === null || column === null) return frame;
  const origin = findSourceMap(fileName)?.findOrigin(line, column);
  if (!origin || !("fileName" in origin)) return frame;
  try {
    const source = origin.fileName.startsWith("file:") ? fileURLToPath(origin.fileName) : origin.fileName;
    return frame.replace(`${fileName}:${line}:${column}`, `${source}:${origin.lineNumber}:${origin.columnNumber}`);
  } catch {
    // ADR-0014: an unsupported source URL must not prevent logging safe frames.
    return frame;
  }
}

function errorStackFrames(error: Error): string | undefined {
  const cached = capturedFrames.get(error);
  if (cached !== undefined) return cached;
  let frames: string | undefined;
  const prepare = Error.prepareStackTrace;
  try {
    // ADR-0014: formatted stacks cannot distinguish message text from actual frames.
    Error.prepareStackTrace = (target, sites) => {
      const formattedFrames = sites.map((site) => `    at ${formatStackFrame(site)}`).join("\n");
      if (target === error) frames = formattedFrames;
      return prepare ? prepare(target, sites) : `${Error.prototype.toString.call(target)}\n${formattedFrames}`;
    };
    void error.stack;
  } finally {
    Error.prepareStackTrace = prepare;
  }
  if (frames !== undefined) capturedFrames.set(error, frames);
  return frames;
}

/** ADR-0014: exception messages can contain Room content; keep only stack frames. */
export function errorFields(error: unknown, options: { fullErrorStack?: boolean } = {}): LogFields {
  if (error instanceof Error) {
    const fields: LogFields = {
      errorName: error.constructor.name,
      stack: options.fullErrorStack ? error.stack : errorStackFrames(error),
    };
    // Drizzle wraps the driver error; only its short code may cross the logging boundary (ADR-0014).
    const code = shortErrorCode(error) ?? shortErrorCode(error.cause);
    if (code !== undefined) fields.errorCode = code;
    return fields;
  }
  return { errorName: typeof error };
}
