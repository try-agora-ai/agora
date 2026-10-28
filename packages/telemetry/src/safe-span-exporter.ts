import type { Attributes, SpanContext } from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import {
  ALLOWED_EVENT,
  ALLOWED_EVENT_ATTRIBUTES,
  ALLOWED_SPAN_ATTRIBUTES,
  ATTR_AGORA_GATE_DECISION,
  ATTR_AGORA_GATE_REASON,
  ATTR_AGORA_GATE_REDO_COUNT,
  ATTR_AGORA_RUN_ID,
  ATTR_AGORA_RUN_OUTCOME,
  ATTR_AGORA_RUN_RETRY_OF,
  ATTR_AGORA_RUN_STATUS,
  ATTR_AGORA_TOOL_ID,
  ATTR_AGORA_TOOL_KIND,
  ATTR_AGORA_TOOL_OPERATION,
  ATTR_AGORA_TOOL_OUTCOME,
  ATTR_DB_COLLECTION_NAME,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_TEMPORAL_WORKFLOW_ID,
  GEN_AI_OPERATION_CHAT,
  GEN_AI_OPERATION_EXECUTE_TOOL,
  HTTP_METHOD_OTHER,
  HTTP_METHODS,
  PG_CONNECTION_SPANS,
  PG_QUERY_SPAN_PREFIX,
  RUN_ID,
  SPAN_OUTPUT_CHECK,
  SPAN_TOOL_SERVER_LIST,
  SQL_OPERATION_OTHER,
  SQL_OPERATIONS,
  TEMPORAL_SPAN_OPERATIONS,
  TOOL_ID,
  TOOL_KIND_MCP,
  TOOL_NAME,
  TOOL_OPERATION,
  UNKNOWN_SPAN_NAME,
} from "./names.ts";

/**
 * #22: a span of a run's workflow carries the run's id. The spans of the workflows are made in Temporal's sandbox,
 * which no span processor of this process sees open; their workflow's id is the run's (`run_…`). The interceptor
 * names it `temporalWorkflowId`, and its sink copies the workflow's info, `workflowId` among it, onto each span; both
 * are read here, before the list drops the second.
 */
function runIdOf(attributes: Attributes): string | undefined {
  for (const value of [attributes[ATTR_AGORA_RUN_ID], attributes[ATTR_TEMPORAL_WORKFLOW_ID], attributes.workflowId]) {
    if (typeof value === "string" && RUN_ID.test(value)) return value;
  }
  return undefined;
}

// A code of our closed lists (`failed`, `model_unavailable`): never words of the provider's.
const CODE = /^[a-z_]+$/;

/**
 * #233: how a run ended, as codes, and the run it repeats, as a run's id: the reason of a failure is told by the span
 * of the run, never by the Room. #305: and what the gate decided on its post. Anything else under these names stays in
 * the process.
 */
function runEndOf(attributes: Attributes): Attributes {
  const kept: Attributes = {};
  const retryOf = attributes[ATTR_AGORA_RUN_RETRY_OF];
  if (typeof retryOf === "string" && RUN_ID.test(retryOf)) kept[ATTR_AGORA_RUN_RETRY_OF] = retryOf;
  // #305: the gate's decision on a post is a code too, and its redos a whole count; #308: and why it redid or held.
  for (const key of [ATTR_AGORA_RUN_STATUS, ATTR_AGORA_RUN_OUTCOME, ATTR_AGORA_GATE_DECISION, ATTR_AGORA_GATE_REASON]) {
    const value = attributes[key];
    if (typeof value === "string" && CODE.test(value)) kept[key] = value;
  }
  const redos = attributes[ATTR_AGORA_GATE_REDO_COUNT];
  if (typeof redos === "number" && Number.isInteger(redos) && redos >= 0) kept[ATTR_AGORA_GATE_REDO_COUNT] = redos;
  return kept;
}

/**
 * #384: the call of an operation of a Tool, each value only in its shape: the kind, the Tool's id, the operation's name
 * and the outcome, a code. Anything else under these names stays in the process.
 */
function toolCallOf(attributes: Attributes): Attributes {
  const kept: Attributes = {};
  const shapes: Array<[string, (value: string) => boolean]> = [
    [ATTR_AGORA_TOOL_KIND, (value) => value === TOOL_KIND_MCP],
    [ATTR_AGORA_TOOL_ID, (value) => TOOL_ID.test(value)],
    [ATTR_AGORA_TOOL_OPERATION, (value) => TOOL_OPERATION.test(value)],
    [ATTR_AGORA_TOOL_OUTCOME, (value) => CODE.test(value)],
  ];
  for (const [key, fits] of shapes) {
    const value = attributes[key];
    if (typeof value === "string" && fits(value)) kept[key] = value;
  }
  return kept;
}

function pick(attributes: Attributes, allowed: ReadonlySet<string>): Attributes {
  return Object.fromEntries(Object.entries(attributes).filter(([key]) => allowed.has(key)));
}

// A route pattern is a constant of the code (`/rooms/:roomId`): letters, digits, `_`, `-`, `.`, `:`, `*` and `/`.
const ROUTE_PATTERN = /^\/[\w\-.:*/]*$/;

function isServerSpanName(name: string): boolean {
  const [method, route, ...rest] = name.split(" ");
  if (method === undefined || rest.length > 0) return false;
  if (!HTTP_METHODS.has(method) && method !== HTTP_METHOD_OTHER) return false;
  return route === undefined || ROUTE_PATTERN.test(route);
}

// The type of a workflow, activity or signal: an identifier of the code.
const TEMPORAL_TYPE = /^[A-Za-z][\w-]*$/;

function isTemporalSpanName(name: string): boolean {
  const [operation, type, ...rest] = name.split(":");
  if (operation === undefined || rest.length > 0 || !TEMPORAL_SPAN_OPERATIONS.has(operation)) return false;
  return type === undefined || TEMPORAL_TYPE.test(type);
}

// A model's id as the providers list it (`gpt-4.1-mini`, `openai/gpt-5`); the API refuses an id off that list.
const MODEL_ID = /^[\w.\-:/]+$/;

function isModelSpanName(name: string): boolean {
  const [operation, model, ...rest] = name.split(" ");
  return operation === GEN_AI_OPERATION_CHAT && model !== undefined && rest.length === 0 && MODEL_ID.test(model);
}

/** #250: `execute_tool <tool>`, the tool a name of the code. */
function isToolSpanName(name: string): boolean {
  const [operation, tool, ...rest] = name.split(" ");
  return operation === GEN_AI_OPERATION_EXECUTE_TOOL && tool !== undefined && rest.length === 0 && TOOL_NAME.test(tool);
}

// Drizzle quotes every identifier; the table is the first one after the keyword that names it.
const TABLE = /\b(?:from|into|update)\s+"([a-z_][a-z0-9_]*)"/i;

/** The operation and the table of a query, read from its SQL text, which itself never leaves the process. */
function describeQuery(sql: unknown): Attributes {
  if (typeof sql !== "string") return { [ATTR_DB_OPERATION_NAME]: SQL_OPERATION_OTHER };
  const first = sql.trim().split(/\s+/, 1)[0]?.toUpperCase().replace(/;$/, "") ?? "";
  const operation = SQL_OPERATIONS.has(first) ? first : SQL_OPERATION_OTHER;
  const table = operation === SQL_OPERATION_OTHER ? undefined : TABLE.exec(sql)?.[1];
  return table === undefined
    ? { [ATTR_DB_OPERATION_NAME]: operation }
    : { [ATTR_DB_OPERATION_NAME]: operation, [ATTR_DB_COLLECTION_NAME]: table.toLowerCase() };
}

/**
 * #360: a span's context without its `tracestate`. It is free text of whoever started the trace, and a span keeps its
 * parent's; the OTLP export would send it as it came (ADR-0014). No service of ours writes one.
 */
function withoutTraceState(context: SpanContext): SpanContext {
  const { traceState: _dropped, ...kept } = context;
  return kept;
}

/**
 * The copy of a span that may leave the process. ADR-0014: an allowlist, not a denylist, over everything that can
 * carry data: the name, the attributes, the events, the status text and the links. The original span is untouched.
 */
function sanitizeSpan(span: ReadableSpan): ReadableSpan {
  let name = span.name;
  const runId = runIdOf(span.attributes);
  // Only a run's id leaves under the run's name, whatever a span set there.
  const { [ATTR_AGORA_RUN_ID]: _set, ...allowed } = pick(span.attributes, ALLOWED_SPAN_ATTRIBUTES);
  let attributes: Attributes = {
    ...allowed,
    ...(runId !== undefined && { [ATTR_AGORA_RUN_ID]: runId }),
    ...runEndOf(span.attributes),
    ...toolCallOf(span.attributes),
  };
  if (name.startsWith(PG_QUERY_SPAN_PREFIX)) {
    // The pg instrumentation names a query by the name of a prepared statement or by the first word of the SQL,
    // and records the SQL text: both are replaced by the operation and the table, as the convention names them.
    const query = describeQuery(span.attributes[ATTR_DB_QUERY_TEXT]);
    attributes = { ...attributes, ...query };
    name = [query[ATTR_DB_OPERATION_NAME], query[ATTR_DB_COLLECTION_NAME]].filter(Boolean).join(" ");
  } else if (
    !PG_CONNECTION_SPANS.has(name) &&
    !isServerSpanName(name) &&
    !isTemporalSpanName(name) &&
    !isModelSpanName(name) &&
    !isToolSpanName(name) &&
    ![
      "run.commit_to_signal",
      "run.schedule_to_child",
      "run.task_to_working",
      "run.task_to_model",
      "run.last_token_to_post",
    ].includes(name) &&
    name !== SPAN_OUTPUT_CHECK &&
    name !== SPAN_TOOL_SERVER_LIST
  ) {
    name = UNKNOWN_SPAN_NAME;
  }
  const context = withoutTraceState(span.spanContext());
  return {
    name,
    kind: span.kind,
    spanContext: () => context,
    ...(span.parentSpanContext ? { parentSpanContext: withoutTraceState(span.parentSpanContext) } : {}),
    startTime: span.startTime,
    endTime: span.endTime,
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    // The status text comes from an error message: only the code leaves.
    status: { code: span.status.code },
    attributes,
    events: span.events
      .filter((event) => event.name === ALLOWED_EVENT)
      .map((event) => ({
        name: event.name,
        time: event.time,
        attributes: pick(event.attributes ?? {}, ALLOWED_EVENT_ATTRIBUTES),
      })),
    links: span.links.map((link) => ({ context: withoutTraceState(link.context) })),
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

/** Every span that reaches `inner` is sanitized first. It is the only span exporter this package creates. */
export function safeSpanExporter(inner: SpanExporter): SpanExporter {
  return {
    export: (spans, resultCallback) => inner.export(spans.map(sanitizeSpan), resultCallback),
    shutdown: () => inner.shutdown(),
    forceFlush: () => inner.forceFlush?.() ?? Promise.resolve(),
  };
}

type ExportResult = Parameters<Parameters<SpanExporter["export"]>[1]>[0];
/** `ExportResultCode.SUCCESS` of `@opentelemetry/core`, which this package does not depend on. */
const SUCCESS: ExportResult = { code: 0 };

/**
 * #22: every exporter of `exporters` gets the spans already through the list, OTLP and any other registered next to
 * it. The spans are filtered once; the export ends when every exporter answered, failed if any failed.
 */
export function safeSpanExporters(exporters: SpanExporter[]): SpanExporter {
  const all: SpanExporter = {
    export: (spans, resultCallback) => {
      let pending = exporters.length;
      let failed: ExportResult | undefined;
      if (pending === 0) resultCallback(SUCCESS);
      for (const exporter of exporters) {
        exporter.export(spans, (result) => {
          if (result.code !== SUCCESS.code) failed ??= result;
          pending -= 1;
          if (pending === 0) resultCallback(failed ?? SUCCESS);
        });
      }
    },
    shutdown: async () => {
      await Promise.all(exporters.map((exporter) => exporter.shutdown()));
    },
    forceFlush: async () => {
      await Promise.all(exporters.map((exporter) => exporter.forceFlush?.()));
    },
  };
  return safeSpanExporter(all);
}
