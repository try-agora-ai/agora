export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export type Logger = {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Logger que repete `bindings` em toda linha (por exemplo, o id da requisição). */
  child(bindings: LogFields): Logger;
};

const order: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type JsonLoggerOptions = {
  level?: LogLevel;
  /** Destino de cada linha; o padrão é a saída padrão do processo. */
  write?: (line: string) => void;
  now?: () => Date;
};

/** Uma linha JSON por evento. O conteúdo das mensagens das Rooms nunca entra aqui. */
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

/** Campos seguros para registrar um erro: nome, mensagem e stack. */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return { errorName: error.name, errorMessage: error.message, stack: error.stack };
  }
  return { errorMessage: String(error) };
}
