import { trace } from "@opentelemetry/api";
import type { Logger } from "../../../../packages/domain/src/index.ts";
import { LOG_SPAN_ID, LOG_TRACE_ID } from "./attributes.ts";

type LogFields = Record<string, unknown>;

function activeTrace(): LogFields {
  const context = trace.getActiveSpan()?.spanContext();
  return context ? { [LOG_TRACE_ID]: context.traceId, [LOG_SPAN_ID]: context.spanId } : {};
}

/**
 * Acrescenta a cada linha o id do rastro e do span ativos no momento do log. Fora de um span
 * (partida, encerramento) a linha sai como antes. No produto isto vira uma opção do
 * `createJsonLogger` (uma função que devolve campos extras), para o domínio não importar o
 * OpenTelemetry.
 */
export function withTraceContext(logger: Logger): Logger {
  return {
    debug: (msg, fields) => logger.debug(msg, { ...activeTrace(), ...fields }),
    info: (msg, fields) => logger.info(msg, { ...activeTrace(), ...fields }),
    warn: (msg, fields) => logger.warn(msg, { ...activeTrace(), ...fields }),
    error: (msg, fields) => logger.error(msg, { ...activeTrace(), ...fields }),
    child: (bindings) => withTraceContext(logger.child(bindings)),
  };
}
