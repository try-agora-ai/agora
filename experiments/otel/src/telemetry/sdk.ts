import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { RedisInstrumentation } from "@opentelemetry/instrumentation-redis";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { type Resource, resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { allowlistExporter } from "./allowlist-exporter.ts";
import { ALLOWED_EVENT_ATTRIBUTES, ALLOWED_SPAN_ATTRIBUTES } from "./attributes.ts";

export type Telemetry = {
  resource: Resource;
  /** O worker do Temporal entrega a este processador os spans criados dentro do workflow. */
  spanProcessor: SpanProcessor;
  /** Envia o que está na fila e encerra. Chame antes de `process.exit`. */
  shutdown(): Promise<void>;
};

// Guardada no objeto global, e não numa variável do módulo: quando o programa é empacotado
// (esbuild), ele carrega uma cópia deste arquivo diferente da que `register.ts` iniciou.
const KEY = Symbol.for("agora.telemetry");
const slot = globalThis as { [KEY]?: Telemetry };

/** Devolve a telemetria iniciada por `register.ts`, ou `undefined` se o processo subiu sem ela. */
export const getTelemetry = (): Telemetry | undefined => slot[KEY];

export function startTelemetry(): Telemetry {
  const started = getTelemetry();
  if (started) return started;

  // Recurso declarado à mão: os detectores automáticos gravam a linha de comando, o nome da
  // máquina e o usuário do sistema, que não estão na lista de permitidos.
  const resource = resourceFromAttributes({
    "service.name": process.env.OTEL_SERVICE_NAME ?? "agora-unknown",
    "service.version": process.env.AGORA_VERSION ?? "0.0.0",
    "deployment.environment.name": process.env.AGORA_ENVIRONMENT ?? "local",
  });

  // Endereço e cabeçalhos vêm das variáveis padrão (OTEL_EXPORTER_OTLP_ENDPOINT e afins).
  const otlp = new OTLPTraceExporter();
  // SPIKE_ATTRIBUTES=raw existe só para mostrar o que as instrumentações gravam por padrão.
  // It turns the whole allowlist off and must not be carried into the product.
  const exporter =
    process.env.SPIKE_ATTRIBUTES === "raw"
      ? otlp
      : allowlistExporter(otlp, { spanAttributes: ALLOWED_SPAN_ATTRIBUTES, eventAttributes: ALLOWED_EVENT_ATTRIBUTES });
  const spanProcessor = new BatchSpanProcessor(exporter);

  const provider = new NodeTracerProvider({ resource, spanProcessors: [spanProcessor] });
  // Registra o provedor global, o propagador W3C (traceparent) e o contexto por AsyncLocalStorage.
  provider.register();

  registerInstrumentations({
    tracerProvider: provider,
    instrumentations: [
      new HttpInstrumentation(),
      new UndiciInstrumentation(),
      new PgInstrumentation(),
      new RedisInstrumentation(),
    ],
  });

  const telemetry = { resource, spanProcessor, shutdown: () => provider.shutdown() };
  slot[KEY] = telemetry;
  return telemetry;
}
