import {
  context,
  createTraceState,
  propagation,
  ROOT_CONTEXT,
  type SpanContext,
  TraceFlags,
  trace,
} from "@opentelemetry/api";
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { expect, it } from "vitest";
import { inRun, traceHeaders } from "./telemetry.ts";

// #332: `fetch` is not instrumented (ADR-0033), so a call to the Core carries its trace in the headers this gives. The
// provider is registered as `startTelemetry` does it, with the W3C propagators.

new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(new InMemorySpanExporter())] }).register();

const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const canary = "zzcanary-private-content";

/** The headers `traceHeaders` gives inside a span, with someone else's entry in the context's baggage. */
function insideASpan(): { headers: Record<string, string>; span: SpanContext } {
  const foreign = propagation.createBaggage({ "user.email": { value: canary } });
  return context.with(propagation.setBaggage(context.active(), foreign), () =>
    trace.getTracer("test").startActiveSpan("execute_tool search_library", (span) => {
      try {
        return { headers: traceHeaders(), span: span.spanContext() };
      } finally {
        span.end();
      }
    }),
  );
}

// fails if: inside a run, the headers do not name the active span as the parent, leave out the run's id the Core
// copies to its spans, or pass on another entry of the baggage
it("inside a run, the headers carry the active span and the run's id, and nothing else", () => {
  const { headers, span } = inRun(RUN, insideASpan);

  expect(headers).toEqual({
    traceparent: `00-${span.traceId}-${span.spanId}-01`,
    baggage: `agora.run.id=${RUN}`,
  });
});

// fails if: a call made outside a run sends a baggage, someone else's entry included
it("outside a run, the headers carry the active span only", () => {
  const { headers, span } = insideASpan();

  expect(headers).toEqual({ traceparent: `00-${span.traceId}-${span.spanId}-01` });
});

// fails if: with no span active, as when the telemetry is off, the call sends a trace or a baggage
it("without an active span, there are no headers", () => {
  expect(traceHeaders()).toEqual({});
});

// fails if: a call made in a trace whose context holds a `tracestate`, free text of whoever started the trace, passes it
// on to the Core, or leaves the trace with it (#360, ADR-0014)
it("in a trace with a tracestate, the headers carry the active span and the run's id, and no tracestate", () => {
  const caller = trace.setSpanContext(ROOT_CONTEXT, {
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
    traceState: createTraceState(`vendor=${canary}`),
  });

  const { headers, span } = context.with(caller, () => inRun(RUN, insideASpan));

  expect(span.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
  expect(headers).toEqual({
    traceparent: `00-0af7651916cd43dd8448eb211c80319c-${span.spanId}-01`,
    baggage: `agora.run.id=${RUN}`,
  });
});
