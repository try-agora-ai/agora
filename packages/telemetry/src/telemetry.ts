import {
  type Context,
  context,
  createContextKey,
  isSpanContextValid,
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { type AnyValue, logs, SeverityNumber } from "@opentelemetry/api-logs";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import {
  detectResources,
  emptyResource,
  envDetector,
  type Resource,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import {
  BatchSpanProcessor,
  NodeTracerProvider,
  NoopSpanProcessor,
  type Span,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-node";
import {
  ATTR_AGORA_GEN_AI_COST_USD,
  ATTR_AGORA_RUN_ID,
  ATTR_AGORA_RUN_OUTCOME,
  ATTR_AGORA_RUN_STATUS,
  ATTR_AGORA_WORKSPACE_ID,
  ATTR_ERROR_TYPE,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_TOKEN_TYPE,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ERROR_TYPE_OTHER,
  GEN_AI_OPERATION_CHAT,
  GEN_AI_TOKEN_TYPE_INPUT,
  GEN_AI_TOKEN_TYPE_OUTPUT,
  HTTP_METHOD_OTHER,
  HTTP_METHODS,
  LOG_SPAN_ID,
  LOG_TRACE_ID,
  METRIC_RUN_COST,
  METRIC_RUN_COUNT,
  METRIC_RUN_DURATION,
  METRIC_RUN_TOKEN_USAGE,
  OUTCOME_NONE,
} from "./names.ts";
import { safeSpanExporters } from "./safe-span-exporter.ts";

type WorkflowSpans = { processor: SpanProcessor; resource: Resource };
type Started = WorkflowSpans & { shutdown(): Promise<unknown> };

const RUN_ID_KEY = createContextKey(ATTR_AGORA_RUN_ID);

/**
 * #22: every span opened inside a run carries the run's id, the automatic ones (Postgres) included: an
 * instrumentation's span does not take its parent's attributes, so this copies the id from the context when the span
 * opens.
 */
class RunIdSpanProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context): void {
    const runId = parentContext.getValue(RUN_ID_KEY);
    if (typeof runId === "string") span.setAttribute(ATTR_AGORA_RUN_ID, runId);
  }
  onEnd(): void {
    // The id is set when the span opens; nothing is left to do when it ends.
  }
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/** Runs `fn` as part of the run `runId` (`run_…`): every span opened inside it carries the run's id (#22). */
export function inRun<T>(runId: string, fn: () => T): T {
  return context.with(context.active().setValue(RUN_ID_KEY, runId), fn);
}

declare global {
  // The entry loaded by `node --import` and the program are bundled apart, each with its own copy of this module; the
  // handle lives on the global object so the program's copy finds what the entry started.
  var agoraTelemetry: Started | undefined;
}

/**
 * Starts the OpenTelemetry SDK: traces, logs and metrics to OTLP/HTTP (ADR-0033), Postgres through the official pg
 * instrumentation. The exporters read their address and credentials from the standard variables
 * (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`); the resource reads `OTEL_SERVICE_NAME` and
 * `OTEL_RESOURCE_ATTRIBUTES`, and takes `serviceName` when they do not name the service. Call it before the program
 * loads pg: the instrumentation patches the module as it loads.
 */
export function startTelemetry(options: { serviceName: string }): void {
  if (globalThis.agoraTelemetry !== undefined) return;
  // Only the variables: the host, process and OS detectors would record the machine name and the command line.
  const resource = resourceFromAttributes({ "service.name": options.serviceName }).merge(
    detectResources({ detectors: [envDetector] }),
  );
  const processor = new BatchSpanProcessor(safeSpanExporters([new OTLPTraceExporter()]));
  const tracerProvider = new NodeTracerProvider({ resource, spanProcessors: [new RunIdSpanProcessor(), processor] });
  tracerProvider.register();
  // Log records come only from our logger, whose fields are already the ones a log line may carry.
  const loggerProvider = new LoggerProvider({
    resource,
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  });
  logs.setGlobalLoggerProvider(loggerProvider);
  // #22: the metrics of the runs, read and exported every minute (the SDK's default) and on shutdown.
  const meterProvider = new MeterProvider({
    resource,
    readers: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
  });
  metrics.setGlobalMeterProvider(meterProvider);
  // Only queries made inside a request: background work does not open traces of its own. Never
  // `enhancedDatabaseReporting`, which records the parameters.
  new PgInstrumentation({ requireParentSpan: true });
  globalThis.agoraTelemetry = {
    processor,
    resource,
    shutdown: () => Promise.all([tracerProvider.shutdown(), loggerProvider.shutdown(), meterProvider.shutdown()]),
  };
}

/**
 * Where the spans of the workflows go. Temporal runs a workflow in a sandbox of its own, with its own tracer; the
 * spans come out of it through a sink, and this is the processor and the resource the sink hands them to: the same
 * as every other span's, through the safe exporter. When the telemetry is off, a processor that drops them.
 */
export function workflowSpans(): WorkflowSpans {
  return globalThis.agoraTelemetry ?? { processor: new NoopSpanProcessor(), resource: emptyResource() };
}

/**
 * Sends what is queued and stops, giving up after `timeoutMs`: an exporter that is down or slow must not delay a
 * restart nor make it end as a failure. Resolves at once when the telemetry never started.
 */
export async function shutdownTelemetry(timeoutMs: number): Promise<void> {
  const started = globalThis.agoraTelemetry;
  if (started === undefined) return;
  const deadline = Promise.withResolvers<void>();
  const timer = setTimeout(deadline.resolve, timeoutMs);
  timer.unref();
  await Promise.race([
    started.shutdown().then(
      () => undefined,
      () => undefined,
    ),
    deadline.promise,
  ]).finally(() => clearTimeout(timer));
}

/** The trace and span a log line is written in, or nothing outside a trace and when the telemetry is off. */
export function traceFields(): Record<string, string> {
  const context = trace.getActiveSpan()?.spanContext();
  if (context === undefined || !isSpanContextValid(context)) return {};
  return { [LOG_TRACE_ID]: context.traceId, [LOG_SPAN_ID]: context.spanId };
}

const SEVERITY = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
} as const;

function toAnyValue(value: unknown): AnyValue {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return JSON.stringify(value) ?? null;
}

/** Sends a record of our logger as an OTLP log record, in the trace it was written in. A no-op when off. */
export function exportLog(record: {
  level: keyof typeof SEVERITY;
  time: Date;
  msg: string;
  fields: Record<string, unknown>;
}): void {
  logs.getLogger("agora").emit({
    timestamp: record.time,
    severityNumber: SEVERITY[record.level],
    severityText: record.level.toUpperCase(),
    body: record.msg,
    attributes: Object.fromEntries(
      Object.entries(record.fields)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, toAnyValue(value)]),
    ),
  });
}

/** A low-cardinality name for why a call failed: the HTTP status the provider answered, or the error's class. */
function errorType(error: unknown): string {
  if (!(error instanceof Error)) return ERROR_TYPE_OTHER;
  const status: unknown = Reflect.get(error, "status");
  return typeof status === "number" ? String(status) : error.name;
}

/**
 * Runs `call`, a call to `model`, in a client span named and described by the generative AI convention: the model,
 * the tokens and the cost of the reply, and the call's duration. Nothing of the conversation goes in (ADR-0014).
 */
export async function traceModelCall<
  T extends {
    usage: {
      /** The input tokens neither read from nor written to the cache, as pi counts them. */
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      costUsd: number;
    };
  },
>(model: string, call: () => Promise<T>): Promise<T> {
  const tracer = trace.getTracer("@agora/telemetry");
  return tracer.startActiveSpan(
    `${GEN_AI_OPERATION_CHAT} ${model}`,
    {
      kind: SpanKind.CLIENT,
      attributes: { [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_CHAT, [ATTR_GEN_AI_REQUEST_MODEL]: model },
    },
    async (span) => {
      try {
        const reply = await call();
        const { inputTokens, cacheReadTokens, cacheWriteTokens } = reply.usage;
        span.setAttributes({
          // The convention counts the cached tokens in the input's; pi counts them apart.
          [ATTR_GEN_AI_USAGE_INPUT_TOKENS]: inputTokens + cacheReadTokens + cacheWriteTokens,
          [ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]: reply.usage.outputTokens,
          [ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: cacheReadTokens,
          [ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS]: cacheWriteTokens,
          [ATTR_AGORA_GEN_AI_COST_USD]: reply.usage.costUsd,
        });
        return reply;
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * Runs `handle` inside the server span of a request. The span is named by the route pattern, never the path with
 * ids, which only `result` knows once the request is handled; without a route (404) it keeps only the method.
 */
export async function traceRequest(
  method: string,
  handle: () => Promise<void>,
  result: () => { route: string | undefined; status: number },
): Promise<void> {
  const knownMethod = HTTP_METHODS.has(method) ? method : HTTP_METHOD_OTHER;
  const tracer = trace.getTracer("@agora/telemetry");
  await tracer.startActiveSpan(
    knownMethod,
    { kind: SpanKind.SERVER, attributes: { [ATTR_HTTP_REQUEST_METHOD]: knownMethod } },
    async (span) => {
      try {
        await handle();
      } finally {
        const { route, status } = result();
        if (route !== undefined) {
          span.updateName(`${knownMethod} ${route}`);
          span.setAttribute(ATTR_HTTP_ROUTE, route);
        }
        span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, status);
        // The convention marks a server span as failed only for 5xx: a 4xx is the client's.
        if (status >= 500) {
          span.setAttribute(ATTR_ERROR_TYPE, String(status));
          span.setStatus({ code: SpanStatusCode.ERROR });
        }
        span.end();
      }
    },
  );
}

/** A finished run as the metrics count it (#22): state, model and what it spent; never the conversation. */
type FinishedRun = {
  workspaceId: string;
  status: string;
  outcome: string | null;
  model: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
};

let runInstruments: ReturnType<typeof createRunInstruments> | undefined;

function createRunInstruments() {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  const meter = metrics.getMeter("@agora/telemetry");
  return {
    count: meter.createCounter(METRIC_RUN_COUNT, { unit: "{run}", description: "Runs finished, by final state" }),
    duration: meter.createHistogram(METRIC_RUN_DURATION, {
      unit: "s",
      description: "From when a run was asked for to its end",
    }),
    cost: meter.createHistogram(METRIC_RUN_COST, {
      unit: "USD",
      description: "Estimated cost of each run, the tokens priced by the model's table",
    }),
    tokens: meter.createHistogram(METRIC_RUN_TOKEN_USAGE, {
      unit: "{token}",
      description: "Tokens each run used, by type and model",
    }),
  };
}

/**
 * Counts a finished run (#22): by final state and outcome, its duration, its cost by workspace and model, and its
 * tokens by model. In memory until the reader exports them: a collector that is down never delays the run.
 */
export function recordFinishedRun(run: FinishedRun): void {
  runInstruments ??= createRunInstruments();
  const state = { [ATTR_AGORA_RUN_STATUS]: run.status, [ATTR_AGORA_RUN_OUTCOME]: run.outcome ?? OUTCOME_NONE };
  runInstruments.count.add(1, state);
  runInstruments.duration.record(run.durationMs / 1000, state);
  runInstruments.cost.record(run.costMicroUsd / 1_000_000, {
    [ATTR_AGORA_WORKSPACE_ID]: run.workspaceId,
    [ATTR_GEN_AI_REQUEST_MODEL]: run.model,
  });
  runInstruments.tokens.record(run.inputTokens, {
    [ATTR_GEN_AI_REQUEST_MODEL]: run.model,
    [ATTR_GEN_AI_TOKEN_TYPE]: GEN_AI_TOKEN_TYPE_INPUT,
  });
  runInstruments.tokens.record(run.outputTokens, {
    [ATTR_GEN_AI_REQUEST_MODEL]: run.model,
    [ATTR_GEN_AI_TOKEN_TYPE]: GEN_AI_TOKEN_TYPE_OUTPUT,
  });
}
