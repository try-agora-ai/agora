import type { Attributes } from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import {
  ALLOWED_EVENT,
  ALLOWED_EVENT_ATTRIBUTES,
  ALLOWED_SPAN_ATTRIBUTES,
  ATTR_DB_COLLECTION_NAME,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  HTTP_METHOD_OTHER,
  HTTP_METHODS,
  PG_CONNECTION_SPANS,
  PG_QUERY_SPAN_PREFIX,
  SQL_OPERATION_OTHER,
  SQL_OPERATIONS,
  UNKNOWN_SPAN_NAME,
} from "./names.ts";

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
 * The copy of a span that may leave the process. ADR-0014: an allowlist, not a denylist, over everything that can
 * carry data: the name, the attributes, the events, the status text and the links. The original span is untouched.
 */
function sanitizeSpan(span: ReadableSpan): ReadableSpan {
  let name = span.name;
  let attributes = pick(span.attributes, ALLOWED_SPAN_ATTRIBUTES);
  if (name.startsWith(PG_QUERY_SPAN_PREFIX)) {
    // The pg instrumentation names a query by the name of a prepared statement or by the first word of the SQL,
    // and records the SQL text: both are replaced by the operation and the table, as the convention names them.
    const query = describeQuery(span.attributes[ATTR_DB_QUERY_TEXT]);
    attributes = { ...attributes, ...query };
    name = [query[ATTR_DB_OPERATION_NAME], query[ATTR_DB_COLLECTION_NAME]].filter(Boolean).join(" ");
  } else if (!PG_CONNECTION_SPANS.has(name) && !isServerSpanName(name)) {
    name = UNKNOWN_SPAN_NAME;
  }
  const context = span.spanContext();
  return {
    name,
    kind: span.kind,
    spanContext: () => context,
    ...(span.parentSpanContext ? { parentSpanContext: span.parentSpanContext } : {}),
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
    links: span.links.map((link) => ({ context: link.context })),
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
