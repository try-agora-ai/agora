import { randomUUID } from "node:crypto";
import {
  type Context,
  context,
  createContextKey,
  isSpanContextValid,
  metrics,
  propagation,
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
import { countDroppedToolResults } from "./gate-metrics.ts";
import { recordMemoryLog } from "./memory-metrics.ts";
import {
  ATTR_AGORA_GEN_AI_COST_USD,
  ATTR_AGORA_GEN_AI_LAST_TOKEN,
  ATTR_AGORA_MODEL_ROUTE,
  ATTR_AGORA_OUTPUT_CHECK_LATENCY_MS,
  ATTR_AGORA_OUTPUT_CHECK_REASON,
  ATTR_AGORA_OUTPUT_CHECK_SCORE,
  ATTR_AGORA_OUTPUT_CHECK_VERDICT,
  ATTR_AGORA_PRICE_VERSION,
  ATTR_AGORA_RUN_BILLING,
  ATTR_AGORA_RUN_CONTEXT_SECTION_TOKENS,
  ATTR_AGORA_RUN_ID,
  ATTR_AGORA_RUN_OUTCOME,
  ATTR_AGORA_RUN_RETRY_OF,
  ATTR_AGORA_RUN_STATUS,
  ATTR_AGORA_TOOL_ID,
  ATTR_AGORA_TOOL_KIND,
  ATTR_AGORA_TOOL_OPERATION,
  ATTR_AGORA_TOOL_OUTCOME,
  ATTR_AGORA_TOOL_RESULT_COUNT,
  ATTR_AGORA_TOOL_RESULT_DROPPED,
  ATTR_AGORA_TOOL_SERVER_INVALID_OPERATION_COUNT,
  ATTR_AGORA_TOOL_SERVER_OPERATION_COUNT,
  ATTR_AGORA_TOOL_SERVER_OUTCOME,
  ATTR_AGORA_TOOL_TIME_CUT,
  ATTR_AGORA_TOOL_TOP_K,
  ATTR_AGORA_TOOL_WAITED_MS,
  ATTR_ERROR_TYPE,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_TOOL_NAME,
  ATTR_GEN_AI_TTFT,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  CONTEXT_BAND_ATTRIBUTES,
  ERROR_TYPE_OTHER,
  GEN_AI_OPERATION_CHAT,
  GEN_AI_OPERATION_EXECUTE_TOOL,
  HTTP_METHOD_OTHER,
  HTTP_METHODS,
  LOG_SPAN_ID,
  LOG_TRACE_ID,
  RUN_ID,
  SPAN_OUTPUT_CHECK,
  SPAN_TOOL_SERVER_LIST,
  TOOL_KIND_MCP,
} from "./names.ts";
import { recordOutputCheck } from "./output-check-metrics.ts";
import { observeProcessUp } from "./process-metrics.ts";
import { recordRunPhase } from "./run-phases.ts";
import { safeSpanExporters } from "./safe-span-exporter.ts";
import { recordMemoryRecall, recordToolCall } from "./tool-metrics.ts";
import { recordToolServerRequest } from "./tool-server-metrics.ts";

type WorkflowSpans = { processor: SpanProcessor; resource: Resource };
type Started = WorkflowSpans & { shutdown(): Promise<unknown>; flushMetrics(): Promise<unknown> };

const RUN_ID_KEY = createContextKey(ATTR_AGORA_RUN_ID);
const RETRY_OF_KEY = createContextKey(ATTR_AGORA_RUN_RETRY_OF);

/**
 * #22: every span opened inside a run carries the run's id, the automatic ones (Postgres) included: an
 * instrumentation's span does not take its parent's attributes, so this copies the id from the context when the span
 * opens.
 */
class RunIdSpanProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context): void {
    const runId = parentContext.getValue(RUN_ID_KEY);
    if (typeof runId === "string") span.setAttribute(ATTR_AGORA_RUN_ID, runId);
    // #233: and, for a run launched again by "Try again", the run it repeats.
    const retryOf = parentContext.getValue(RETRY_OF_KEY);
    if (typeof retryOf === "string") span.setAttribute(ATTR_AGORA_RUN_RETRY_OF, retryOf);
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

/**
 * Runs `fn` as part of the run `runId` (`run_…`): every span opened inside it carries the run's id (#22), and the run
 * it repeats, `retryOf` (`run_…`), when "Try again" launched it (#233).
 */
export function inRun<T>(runId: string, fn: () => T, retryOf?: string): T {
  const inside = context.active().setValue(RUN_ID_KEY, runId);
  return context.with(retryOf === undefined ? inside : inside.setValue(RETRY_OF_KEY, retryOf), fn);
}

/**
 * #233: the span of the step that ended a run says how it ended, as codes: the reason a run failed or stopped is told
 * here and in the run's record, never in the Room.
 */
export function markRunEnd(end: { status: string; outcome: string | null }): void {
  trace.getActiveSpan()?.setAttributes({
    [ATTR_AGORA_RUN_STATUS]: end.status,
    ...(end.outcome !== null && { [ATTR_AGORA_RUN_OUTCOME]: end.outcome }),
  });
}

declare global {
  // The entry loaded by `node --import` and the program are bundled apart, each with its own copy of this module; the
  // handle lives on the global object so the program's copy finds what the entry started.
  var agoraTelemetry: Started | undefined;
}

/**
 * The resource of every signal: the service's name and a random id per process, as the OpenTelemetry conventions
 * advise, then what the variables say, which wins. Only the variables: the host, process and OS detectors would record
 * the machine name and the command line. #1078: the id becomes the series' `instance`, so the alerts' join to
 * `target_info` finds this process's environment and no other.
 */
export function telemetryResource(serviceName: string): Resource {
  return resourceFromAttributes({ "service.name": serviceName, "service.instance.id": randomUUID() }).merge(
    detectResources({ detectors: [envDetector] }),
  );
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
  const resource = telemetryResource(options.serviceName);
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
  observeProcessUp(meterProvider);
  // Only queries made inside a request: background work does not open traces of its own. Never
  // `enhancedDatabaseReporting`, which records the parameters.
  new PgInstrumentation({ requireParentSpan: true });
  globalThis.agoraTelemetry = {
    processor,
    resource,
    shutdown: () => Promise.all([tracerProvider.shutdown(), loggerProvider.shutdown(), meterProvider.shutdown()]),
    flushMetrics: () => meterProvider.forceFlush(),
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

/**
 * #1078: exports the metrics now, giving up after `timeoutMs`, so a collector that is down never holds the caller.
 * Resolves at once when the telemetry never started.
 */
export async function flushMetrics(timeoutMs: number): Promise<void> {
  const started = globalThis.agoraTelemetry;
  if (started === undefined) return;
  const deadline = Promise.withResolvers<void>();
  const timer = setTimeout(deadline.resolve, timeoutMs);
  timer.unref();
  await Promise.race([
    started.flushMetrics().then(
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
  recordMemoryLog(record.msg, record.fields);
  // ADR-0072: the domain emits timings through its existing logger port, without a telemetry dependency.
  if (record.msg === "run launch responded") {
    const { runId, committedAt, respondedAt } = record.fields;
    if (
      typeof runId === "string" &&
      RUN_ID.test(runId) &&
      typeof committedAt === "number" &&
      typeof respondedAt === "number" &&
      Number.isFinite(committedAt) &&
      Number.isFinite(respondedAt) &&
      respondedAt >= committedAt
    ) {
      recordRunPhase("run.commit_to_signal", runId, committedAt, respondedAt);
    }
  }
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
  // #1225 (ADR-0141): the LLM gateway's own failure apart from the provider's, which keeps the provider's status.
  if (Reflect.get(error, "failedAt") === "gateway") {
    return typeof status === "number" ? `gateway_${status}` : "gateway_unreachable";
  }
  return typeof status === "number" ? String(status) : error.name;
}

/**
 * Runs `call`, a call to `model`, in a client span named and described by the generative AI convention: the model,
 * the tokens and the cost of the reply, and the call's duration. Nothing of the conversation goes in (ADR-0014).
 * #315: with `contextSectionTokens`, the size of the section of the run's context, as a count.
 */
export async function traceModelCall<
  T extends {
    /** None for a call cut short (#37): the provider reports zero for it, which is not what it charged. */
    usage?: {
      /** The input tokens neither read from nor written to the cache, as pi counts them. */
      inputTokens: number;
      outputTokens: number;
      /** #1302: the part of `outputTokens` the model spent reasoning, when the provider reports it. */
      reasoningTokens?: number | undefined;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      costUsd: number;
    };
    // Whatever else the reply carries, which never reaches the span.
    [field: string]: unknown;
  },
>(
  model: string,
  call: (timing: (event: "request" | "token" | "end") => void) => Promise<T>,
  prompt: {
    contextSectionTokens?: number | undefined;
    contextBandTokens?: { fixed: number; snapshot: number; conversation: number; dynamic: number } | undefined;
    billing?: "api" | "subscription";
    provider?: string;
    /** #1225 (ADR-0141): through the LLM gateway or directly to the provider. */
    route?: "gateway" | "direct";
    /**
     * #1313: the version of the price table that prices the reply's calls; set as the span starts, so a reply that
     * fails or is cut short after a call the run paid for still says it.
     */
    priceVersion?: string;
  } = {},
): Promise<T> {
  const tracer = trace.getTracer("@agora/telemetry");
  return tracer.startActiveSpan(
    `${GEN_AI_OPERATION_CHAT} ${model}`,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        ...Object.fromEntries(
          Object.entries(prompt.contextBandTokens ?? {}).flatMap(([band, value]) => {
            const attribute = Object.entries(CONTEXT_BAND_ATTRIBUTES).find(([key]) => key === band)?.[1];
            return attribute === undefined ? [] : [[attribute, value]];
          }),
        ),
        [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_CHAT,
        [ATTR_GEN_AI_REQUEST_MODEL]: model,
        [ATTR_AGORA_RUN_BILLING]: prompt.billing,
        [ATTR_GEN_AI_PROVIDER_NAME]: prompt.provider,
        [ATTR_AGORA_MODEL_ROUTE]: prompt.route,
        [ATTR_AGORA_PRICE_VERSION]: prompt.priceVersion,
        ...(prompt.contextSectionTokens !== undefined && {
          [ATTR_AGORA_RUN_CONTEXT_SECTION_TOKENS]: prompt.contextSectionTokens,
        }),
      },
    },
    async (span) => {
      let requestedAt: number | undefined;
      let firstToken = true;
      const timing = (event: "request" | "token" | "end") => {
        if (event === "request") requestedAt ??= performance.now();
        if (event !== "token" || requestedAt === undefined) return;
        const seconds = (performance.now() - requestedAt) / 1000;
        if (firstToken) span.setAttribute(ATTR_GEN_AI_TTFT, seconds);
        firstToken = false;
        span.setAttribute(ATTR_AGORA_GEN_AI_LAST_TOKEN, seconds);
      };
      try {
        const reply = await call(timing);
        if (reply.usage === undefined) return reply;
        const { inputTokens, cacheReadTokens, cacheWriteTokens } = reply.usage;
        span.setAttributes({
          // The convention counts the cached tokens in the input's; pi counts them apart.
          [ATTR_GEN_AI_USAGE_INPUT_TOKENS]: inputTokens + cacheReadTokens + cacheWriteTokens,
          [ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]: reply.usage.outputTokens,
          ...(reply.usage.reasoningTokens !== undefined && {
            [ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]: reply.usage.reasoningTokens,
          }),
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

/**
 * #250: runs `call`, a call of the tool `tool` by a run's agent, in its span, named and described by the generative AI
 * convention: the tool, how many results it gave the model and the call's duration; never the arguments nor what it
 * read (ADR-0014). It is counted by its result too. #319: a search adds how many chunks it asked for and whether it
 * was cut by time. #307: and how many results the Room Output Gate left out (G2), counted by tool. #385: a tool that
 * says how it ended (`wait_for_run`) is counted by that, and its span says it, with how long it waited. #986: a call
 * that read the Room's history (`recall`) is measured in `agora.memory.recall` by how many messages it gave.
 */
export async function traceToolCall<
  T extends {
    resultCount: number;
    search?: { topK: number; cutByTime: boolean } | undefined;
    dropped?: number | undefined;
    outcome?: string | undefined;
    waitedMs?: number | undefined;
    recall?: true | undefined;
    asOf?: boolean | undefined;
    recallScope?: "room" | "my_rooms" | undefined;
  },
>(tool: string, call: () => Promise<T>): Promise<T> {
  const tracer = trace.getTracer("@agora/telemetry");
  return tracer.startActiveSpan(
    `${GEN_AI_OPERATION_EXECUTE_TOOL} ${tool}`,
    {
      kind: SpanKind.INTERNAL,
      attributes: { [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_EXECUTE_TOOL, [ATTR_GEN_AI_TOOL_NAME]: tool },
    },
    async (span) => {
      try {
        const output = await call();
        span.setAttribute(ATTR_AGORA_TOOL_RESULT_COUNT, output.resultCount);
        if (output.search) {
          span.setAttribute(ATTR_AGORA_TOOL_TOP_K, output.search.topK);
          span.setAttribute(ATTR_AGORA_TOOL_TIME_CUT, output.search.cutByTime);
        }
        // #307: how many results G2 left out, counted too.
        if (output.dropped !== undefined) {
          span.setAttribute(ATTR_AGORA_TOOL_RESULT_DROPPED, output.dropped);
          countDroppedToolResults(tool, output.dropped);
        }
        if (output.outcome !== undefined) span.setAttribute(ATTR_AGORA_TOOL_OUTCOME, output.outcome);
        if (output.waitedMs !== undefined) span.setAttribute(ATTR_AGORA_TOOL_WAITED_MS, output.waitedMs);
        recordToolCall(tool, output.outcome ?? (output.resultCount > 0 ? "found" : "empty"));
        // #986: a read of the Room's history, measured by how many messages it gave.
        if (output.recall) recordMemoryRecall(tool, output.resultCount, output.asOf, output.recallScope);
        return output;
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        span.setStatus({ code: SpanStatusCode.ERROR });
        recordToolCall(tool, "failed");
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * #384: runs `call`, one call of an operation of a Tool, in a span named `execute_tool mcp` with the Tool's id, the
 * operation and how it ended, and counts it by its outcome. What the operation read never reaches the span (ADR-0014).
 */
export async function traceMcpToolCall<T extends { resultCount: number; outcome?: string | undefined }>(
  call: { kind: "mcp"; toolId: string; operation: string },
  run: () => Promise<T>,
): Promise<T> {
  const tracer = trace.getTracer("@agora/telemetry");
  return tracer.startActiveSpan(
    `${GEN_AI_OPERATION_EXECUTE_TOOL} ${TOOL_KIND_MCP}`,
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        [ATTR_GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_EXECUTE_TOOL,
        [ATTR_GEN_AI_TOOL_NAME]: TOOL_KIND_MCP,
        [ATTR_AGORA_TOOL_KIND]: call.kind,
        [ATTR_AGORA_TOOL_ID]: call.toolId,
        [ATTR_AGORA_TOOL_OPERATION]: call.operation,
      },
    },
    async (span) => {
      try {
        const output = await run();
        const outcome = output.outcome ?? "ok";
        span.setAttribute(ATTR_AGORA_TOOL_OUTCOME, outcome);
        span.setAttribute(ATTR_AGORA_TOOL_RESULT_COUNT, output.resultCount);
        recordToolCall(TOOL_KIND_MCP, outcome);
        return output;
      } catch (error) {
        span.setAttribute(ATTR_AGORA_TOOL_OUTCOME, "failed");
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        span.setStatus({ code: SpanStatusCode.ERROR });
        recordToolCall(TOOL_KIND_MCP, "failed");
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/** #302: how the Output Checker judged a reply, as its step returns it: codes and numbers only. */
type OutputCheck = {
  type: "output_check.passed" | "output_check.flagged" | "output_check.failed";
  score: number | null;
  latencyMs: number;
  reason: "timeout" | "error" | null;
  /** Whether the verdict was written in the log of audit; a failure left for the next attempt was not. */
  recorded: boolean;
};

/**
 * #302: runs `call`, one attempt of the Output Checker's step, in a span named `output_check` with its verdict, score,
 * latency and, for a failure, why; a verdict recorded is counted (ADR-0057). Whatever else `call` returns never
 * reaches the span (ADR-0014).
 */
export async function traceOutputCheck<T extends OutputCheck>(call: () => Promise<T>): Promise<T> {
  const tracer = trace.getTracer("@agora/telemetry");
  return tracer.startActiveSpan(SPAN_OUTPUT_CHECK, { kind: SpanKind.INTERNAL }, async (span) => {
    try {
      const check = await call();
      const verdict =
        check.type === "output_check.failed" ? "failed" : check.type === "output_check.passed" ? "passed" : "flagged";
      span.setAttributes({
        [ATTR_AGORA_OUTPUT_CHECK_VERDICT]: verdict,
        [ATTR_AGORA_OUTPUT_CHECK_LATENCY_MS]: check.latencyMs,
        ...(check.score !== null && { [ATTR_AGORA_OUTPUT_CHECK_SCORE]: check.score }),
        ...(check.reason !== null && { [ATTR_AGORA_OUTPUT_CHECK_REASON]: check.reason }),
      });
      if (check.recorded) recordOutputCheck({ verdict, latencyMs: check.latencyMs });
      return check;
    } catch (error) {
      span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

/**
 * #382: the read of a Tool's operations from its MCP server, in a span named `tool_server.list` with its outcome and,
 * when it answered, how many it offers; and counted by outcome. Only the code of a refusal leaves, never the address,
 * the token nor what the operations are (ADR-0014).
 */
export async function traceToolServerList<
  T extends { ok: true; value: readonly unknown[] } | { ok: false; error: { code: string } },
>(
  list: () => Promise<T>,
  /** #1402: how many of the operations listed are invalid, as the caller judges them; never which. */
  countInvalid?: (operations: Extract<T, { ok: true }>["value"]) => number,
): Promise<T> {
  const tracer = trace.getTracer("@agora/telemetry");
  return tracer.startActiveSpan(SPAN_TOOL_SERVER_LIST, { kind: SpanKind.CLIENT }, async (span) => {
    try {
      const result = await list();
      const outcome = result.ok ? "ok" : result.error.code;
      span.setAttributes({
        [ATTR_AGORA_TOOL_SERVER_OUTCOME]: outcome,
        ...(result.ok && { [ATTR_AGORA_TOOL_SERVER_OPERATION_COUNT]: result.value.length }),
        ...(result.ok &&
          countInvalid !== undefined && {
            [ATTR_AGORA_TOOL_SERVER_INVALID_OPERATION_COUNT]: countInvalid(result.value),
          }),
      });
      recordToolServerRequest("list", outcome);
      return result;
    } catch (error) {
      span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
      span.setStatus({ code: SpanStatusCode.ERROR });
      recordToolServerRequest("list", "error");
      throw error;
    } finally {
      span.end();
    }
  });
}

/**
 * #332: the W3C headers that carry the active trace to a service of ours called over HTTP (the Core), whose spans then
 * open under the caller's: `traceparent`, and, inside a run, a `baggage` holding only the run's id, which the Core
 * copies to its spans (ADR-0038). Nothing else of the context's baggage leaves, nor its `tracestate`, free text of
 * whoever started the trace (#360). `fetch` is not instrumented (ADR-0033), so the caller adds these itself; none when
 * no span is active or the telemetry is off.
 */
export function traceHeaders(): Record<string, string> {
  const active = context.active();
  const runId = active.getValue(RUN_ID_KEY);
  const sent =
    typeof runId === "string"
      ? propagation.setBaggage(active, propagation.createBaggage({ [ATTR_AGORA_RUN_ID]: { value: runId } }))
      : propagation.deleteBaggage(active);
  const headers: Record<string, string> = {};
  propagation.inject(sent, headers);
  const { tracestate: _dropped, ...kept } = headers;
  return kept;
}
