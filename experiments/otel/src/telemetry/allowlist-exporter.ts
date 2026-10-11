import type { Attributes } from "@opentelemetry/api";
import type { ExportResult } from "@opentelemetry/core";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";

export type AllowlistOptions = {
  spanAttributes: ReadonlySet<string>;
  eventAttributes: ReadonlySet<string>;
};

function pick(attributes: Attributes, allowed: ReadonlySet<string>): Attributes {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (allowed.has(key)) kept[key] = value;
  }
  return kept;
}

/**
 * Cópia do span só com os atributos que a lista permite. O span original não é alterado.
 * Names are NOT filtered: `span.name` and `event.name` pass through unchanged.
 */
export function sanitizeSpan(span: ReadableSpan, options: AllowlistOptions): ReadableSpan {
  const context = span.spanContext();
  return {
    name: span.name,
    kind: span.kind,
    spanContext: () => context,
    ...(span.parentSpanContext ? { parentSpanContext: span.parentSpanContext } : {}),
    startTime: span.startTime,
    endTime: span.endTime,
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    // O texto do status vem da mensagem do erro: fica só o código.
    status: { code: span.status.code },
    attributes: pick(span.attributes, options.spanAttributes),
    events: span.events.map((event) => ({
      name: event.name,
      time: event.time,
      attributes: pick(event.attributes ?? {}, options.eventAttributes),
    })),
    links: span.links.map((link) => ({ context: link.context })),
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

/**
 * Wraps ONE exporter: every span that reaches `inner` goes through `sanitizeSpan` first.
 *
 * What it does not cover (measured by the independent review of this experiment):
 * - span names and event names are copied as they come. The `pg` instrumentation builds the span
 *   name from the prepared statement name or from the first word of the SQL text, and a manual
 *   span carries whatever name the code gives it;
 * - the value of an allowed attribute is not checked, only the key;
 * - any other exporter or span processor attached to the same provider receives the raw span.
 */
export function allowlistExporter(inner: SpanExporter, options: AllowlistOptions): SpanExporter {
  return {
    export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void) {
      inner.export(
        spans.map((span) => sanitizeSpan(span, options)),
        resultCallback,
      );
    },
    shutdown: () => inner.shutdown(),
    forceFlush: () => inner.forceFlush?.() ?? Promise.resolve(),
  };
}
