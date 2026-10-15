type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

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
};

/** One JSON line per event. The content of Room messages never goes in here. */
export function createJsonLogger(options: JsonLoggerOptions = {}): Logger {
  const minimum = order[options.level ?? "info"];
  const write = options.write ?? ((line: string) => void process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());

  const build = (bindings: LogFields): Logger => {
    const log =
      (level: LogLevel) =>
      (msg: string, fields: LogFields = {}) => {
        if (order[level] < minimum) return;
        write(JSON.stringify({ level, time: now().toISOString(), msg, ...bindings, ...fields }));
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

/** ADR-0014: exception messages can contain Room content; keep only stack frames. */
export function errorFields(error: unknown, options: { fullErrorStack?: boolean } = {}): LogFields {
  if (error instanceof Error) {
    const stack = error.stack;
    // V8 includes the entire message before the frames, even when the message spans multiple lines.
    const heading = error.message ? `${error.name}: ${error.message}` : error.name;
    let frames = stack?.startsWith(heading) ? stack.slice(heading.length) : stack;
    // V8 caches the heading; name/message may have changed since. Skip to a source or native frame.
    if (stack && !stack.startsWith(heading)) {
      const start = stack.search(/^[ \t]+at .+(?::\d+:\d+\)?|\(native\)|\(<anonymous>\))$/m);
      frames = start < 0 ? "" : stack.slice(start);
    }
    const fields: LogFields = {
      errorName: error.constructor.name,
      stack: options.fullErrorStack
        ? stack
        : frames
            ?.split("\n")
            .filter((line) => /^\s*at /.test(line))
            .join("\n"),
    };
    // Drizzle wraps the driver error; only its short code may cross the logging boundary (ADR-0014).
    const code = shortErrorCode(error) ?? shortErrorCode(error.cause);
    if (code !== undefined) fields.errorCode = code;
    return fields;
  }
  return { errorName: typeof error };
}
