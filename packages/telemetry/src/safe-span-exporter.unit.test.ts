import { createTraceState, ROOT_CONTEXT, SpanKind, SpanStatusCode, TraceFlags, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { expect, it } from "vitest";
import { safeSpanExporter, safeSpanExporters } from "./safe-span-exporter.ts";
import { startOtlpReceiver } from "./testing/otlp-receiver.ts";

const canary = "zzcanary-private-content";

/** A provider whose spans reach memory only through the safe exporter, as they reach OTLP in production. */
function tracerThroughSafeExporter() {
  const memory = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(safeSpanExporter(memory))] });
  return { tracer: provider.getTracer("test"), exported: () => memory.getFinishedSpans() };
}

// fails if: an attribute outside the list, the status text or an exception message leaves the process
it("keeps only the allowed attributes, the status code and the exception type", () => {
  const { tracer, exported } = tracerThroughSafeExporter();

  const span = tracer.startSpan("GET /rooms/:roomId", { kind: SpanKind.SERVER });
  span.setAttributes({
    "http.request.method": "GET",
    "http.route": "/rooms/:roomId",
    "http.response.status_code": 500,
    "url.path": `/rooms/${canary}`,
    "url.query": `q=${canary}`,
    "client.address": "203.0.113.7",
    "user_agent.original": canary,
  });
  span.recordException(new TypeError(`Private: ${canary}`));
  span.addEvent(`got ${canary}`, { note: canary });
  span.setStatus({ code: SpanStatusCode.ERROR, message: canary });
  span.end();

  const [sent] = exported();
  expect(sent?.name).toBe("GET /rooms/:roomId");
  expect(sent?.attributes).toEqual({
    "http.request.method": "GET",
    "http.route": "/rooms/:roomId",
    "http.response.status_code": 500,
  });
  expect(sent?.status).toEqual({ code: SpanStatusCode.ERROR });
  expect(sent?.events.map((event) => ({ name: event.name, attributes: event.attributes }))).toEqual([
    { name: "exception", attributes: { "exception.type": "TypeError" } },
  ]);
  expect(JSON.stringify(sent).toLowerCase()).not.toContain(canary);
});

// fails if: a span named with data (a manual span, a prepared statement) leaves with that name
it.each([
  { name: "GET", expected: "GET" },
  { name: "POST /rooms/:roomId/messages", expected: "POST /rooms/:roomId/messages" },
  { name: "pg.connect", expected: "pg.connect" },
  { name: "pg-pool.connect", expected: "pg-pool.connect" },
  { name: `summarize ${canary}`, expected: "span" },
  { name: `GET /rooms/${canary} now`, expected: "span" },
  { name: `pg.query:${canary.toUpperCase()} agora_api`, expected: "QUERY" },
  // The Temporal interceptor's spans: an operation, and the type of workflow, activity or signal it acts on.
  { name: "SignalWithStartWorkflow:agentQueueWorkflow", expected: "SignalWithStartWorkflow:agentQueueWorkflow" },
  { name: "HandleSignal:enqueueRun", expected: "HandleSignal:enqueueRun" },
  { name: "StartChildWorkflow:agentRunWorkflow", expected: "StartChildWorkflow:agentRunWorkflow" },
  { name: "RunWorkflow:agentRunWorkflow", expected: "RunWorkflow:agentRunWorkflow" },
  { name: "StartActivity:generateReply", expected: "StartActivity:generateReply" },
  { name: "RunActivity:generateReply", expected: "RunActivity:generateReply" },
  { name: "DescribeWorkflow", expected: "DescribeWorkflow" },
  { name: `RunActivity:${canary} now`, expected: "span" },
  { name: `Summarize:${canary}`, expected: "span" },
  // The model's call, named by the convention: the operation and the model, an id from the providers' list.
  { name: "chat gpt-4.1-mini", expected: "chat gpt-4.1-mini" },
  { name: `chat ${canary} now`, expected: "span" },
])("the span named $name leaves as $expected", ({ name, expected }) => {
  const { tracer, exported } = tracerThroughSafeExporter();

  tracer.startSpan(name).end();

  expect(exported()[0]?.name).toBe(expected);
});

// fails if: the Temporal interceptor's attributes leave beyond the workflow's id, which leads to it in Temporal: the
// sink of the workflow spans copies the whole workflow info into them, memo and search attributes included
it("a Temporal span leaves with the workflow's id and its run's only", () => {
  const { tracer, exported } = tracerThroughSafeExporter();

  const span = tracer.startSpan("RunWorkflow:agentRunWorkflow");
  span.setAttributes({
    temporalWorkflowId: "run_0199e5c2-0000-7000-8000-000000000006",
    run_id: "0199e5c2-0000-7000-8000-00000000000a",
    temporalActivityId: "1",
    taskQueue: "agent-runs",
    memo: canary,
    searchAttributes: canary,
  });
  span.end();

  // #22: the workflow of a run is part of the run.
  expect(exported()[0]?.attributes).toEqual({
    temporalWorkflowId: "run_0199e5c2-0000-7000-8000-000000000006",
    "agora.run.id": "run_0199e5c2-0000-7000-8000-000000000006",
  });
});

// fails if: the model, the tokens or the cost of the model's call do not leave, or something else does with them
it("the model's span leaves with the model, the tokens and the cost", () => {
  const { tracer, exported } = tracerThroughSafeExporter();

  const span = tracer.startSpan("chat gpt-4.1-mini", { kind: SpanKind.CLIENT });
  span.setAttributes({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "gen_ai.usage.input_tokens": 1000,
    "gen_ai.usage.output_tokens": 500,
    "agora.gen_ai.cost_usd": 0.0061,
    "gen_ai.input.messages": canary,
    "gen_ai.output.messages": canary,
    "gen_ai.system_instructions": canary,
  });
  span.end();

  expect(exported()[0]?.attributes).toEqual({
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "gpt-4.1-mini",
    "gen_ai.usage.input_tokens": 1000,
    "gen_ai.usage.output_tokens": 500,
    "agora.gen_ai.cost_usd": 0.0061,
  });
});

// fails if: the SQL text leaves the process, or the operation and the table are lost with it
it.each([
  {
    sql: 'select "id", "name" from "room" where ("room"."workspace_id" = $1 and "room"."id" = $2)',
    name: "SELECT room",
    attributes: { "db.operation.name": "SELECT", "db.collection.name": "room" },
  },
  {
    sql: 'insert into "room_event" ("id", "payload") values ($1, $2) returning "seq"',
    name: "INSERT room_event",
    attributes: { "db.operation.name": "INSERT", "db.collection.name": "room_event" },
  },
  {
    sql: 'update "room" set "last_seq" = "room"."last_seq" + 1 where "room"."id" = $1',
    name: "UPDATE room",
    attributes: { "db.operation.name": "UPDATE", "db.collection.name": "room" },
  },
  { sql: "begin", name: "BEGIN", attributes: { "db.operation.name": "BEGIN" } },
  { sql: `/* ${canary} */ select 1`, name: "QUERY", attributes: { "db.operation.name": "QUERY" } },
])("a query span for $sql leaves as $name, without the SQL", ({ sql, name, attributes }) => {
  const { tracer, exported } = tracerThroughSafeExporter();

  const span = tracer.startSpan(`pg.query:${sql.split(" ")[0]?.toUpperCase()} agora_api`, { kind: SpanKind.CLIENT });
  span.setAttributes({
    "db.system.name": "postgresql",
    "db.namespace": "agora_api",
    "db.query.text": sql,
    "server.address": "db.internal",
    "server.port": 5432,
  });
  span.end();

  const [sent] = exported();
  expect(sent?.name).toBe(name);
  expect(sent?.attributes).toEqual({
    "db.system.name": "postgresql",
    "db.namespace": "agora_api",
    "server.address": "db.internal",
    "server.port": 5432,
    ...attributes,
  });
});

const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-000000000001";

// fails if: a span of a run's workflow, made in Temporal's sandbox, leaves without the run's id, a span of the agent's
// queue gets one, or a value that is not a run's id leaves under its name (#22)
it.each([
  { name: "the sink's workflow info", attributes: { workflowId: RUN }, expected: RUN },
  { name: "the interceptor's workflow id", attributes: { temporalWorkflowId: RUN }, expected: RUN },
  { name: "the id set by the run's context", attributes: { "agora.run.id": RUN }, expected: RUN },
  {
    name: "the queue's workflow",
    attributes: { workflowId: "queue_room_x_agent_y", temporalWorkflowId: "queue_room_x_agent_y" },
    expected: undefined,
  },
  { name: "a value that is not a run's id", attributes: { "agora.run.id": canary }, expected: undefined },
])("a span with $name leaves with agora.run.id $expected", ({ attributes, expected }) => {
  const { tracer, exported } = tracerThroughSafeExporter();

  tracer.startSpan("RunWorkflow:agentRunWorkflow", { attributes }).end();

  const [sent] = exported();
  expect(sent?.attributes["agora.run.id"]).toBe(expected);
  expect(sent?.attributes.workflowId).toBeUndefined();
});

// fails if: a second exporter registered next to OTLP gets the raw span, outside the list (#22)
it("every exporter registered behind the list gets the span already filtered", () => {
  const first = new InMemorySpanExporter();
  const second = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(safeSpanExporters([first, second]))],
  });

  const span = provider.getTracer("test").startSpan(`summarize ${canary}`, { attributes: { note: canary } });
  span.addEvent(`got ${canary}`);
  span.end();

  for (const exporter of [first, second]) {
    const [sent] = exporter.getFinishedSpans();
    expect(sent?.name).toBe("span");
    expect(sent?.attributes).toEqual({});
    expect(sent?.events).toEqual([]);
  }
});

// fails if: the run a retried run repeats does not leave with its span, leaves under a value that is not a run's id,
// or how a run ended leaves as anything but a code (#233: the reason of a failure is in the span, never in the Room)
it("a run's span leaves with the run it repeats and how it ended, only as a run's id and as codes", () => {
  const { tracer, exported } = tracerThroughSafeExporter();
  const retryOf = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";

  const ended = tracer.startSpan("RunActivity:endRun");
  ended.setAttributes({
    "agora.run.retry_of": retryOf,
    "agora.run.status": "failed",
    "agora.run.outcome": "model_unavailable",
  });
  ended.end();
  const tampered = tracer.startSpan("RunActivity:endRun");
  tampered.setAttributes({
    "agora.run.retry_of": canary,
    "agora.run.status": `failed ${canary}`,
    "agora.run.outcome": `The model said: ${canary}`,
  });
  tampered.end();

  expect(exported().map((span) => span.attributes)).toEqual([
    { "agora.run.retry_of": retryOf, "agora.run.status": "failed", "agora.run.outcome": "model_unavailable" },
    {},
  ]);
});

// fails if: the gate's decision on a post leaves as anything but a code, or its count of redos as anything but a whole
// number (#305)
it("the span of a post leaves with the gate's decision as a code and the redos as a count", () => {
  const { tracer, exported } = tracerThroughSafeExporter();

  const posted = tracer.startSpan("RunActivity:postReply");
  posted.setAttributes({ "agora.gate.decision": "redone", "agora.gate.redo_count": 2 });
  posted.end();
  const tampered = tracer.startSpan("RunActivity:postReply");
  tampered.setAttributes({ "agora.gate.decision": `redone ${canary}`, "agora.gate.redo_count": canary });
  tampered.end();

  expect(exported().map((span) => span.attributes)).toEqual([
    { "agora.gate.decision": "redone", "agora.gate.redo_count": 2 },
    {},
  ]);
});

// fails if: why the gate redid or held a reply leaves as anything but a code (#308)
it("the span of a post leaves with why the gate redid or held the reply as a code", () => {
  const { tracer, exported } = tracerThroughSafeExporter();

  const redone = tracer.startSpan("RunActivity:postGatedReplyV3");
  redone.setAttributes({ "agora.gate.decision": "redone", "agora.gate.reason": "citation_outside_room" });
  redone.end();
  const tampered = tracer.startSpan("RunActivity:postGatedReplyV3");
  tampered.setAttributes({ "agora.gate.decision": "held", "agora.gate.reason": `citation ${canary}` });
  tampered.end();

  expect(exported().map((span) => span.attributes)).toEqual([
    { "agora.gate.decision": "redone", "agora.gate.reason": "citation_outside_room" },
    { "agora.gate.decision": "held" },
  ]);
});

// fails if: a caller's `tracestate`, free text the span context keeps in every span of its trace and in a link, leaves
// in the OTLP export, or the span leaves the caller's trace with it (#360, ADR-0014)
it("a span under a parent with a tracestate leaves in the parent's trace, and the OTLP export carries no tracestate", async () => {
  const receiver = await startOtlpReceiver();
  const provider = new BasicTracerProvider({
    spanProcessors: [
      new SimpleSpanProcessor(safeSpanExporter(new OTLPTraceExporter({ url: `${receiver.endpoint}/v1/traces` }))),
    ],
  });
  const caller = {
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
    traceState: createTraceState(`vendor=${canary}`),
  };

  provider
    .getTracer("test")
    .startSpan(
      "RunActivity:generateReply",
      { links: [{ context: caller }] },
      trace.setSpanContext(ROOT_CONTEXT, caller),
    )
    .end();
  await provider.shutdown();
  await receiver.close();

  expect(receiver.spans.map((span) => [span.name, span.traceId, span.parentSpanId])).toEqual([
    ["RunActivity:generateReply", caller.traceId, caller.spanId],
  ]);
  expect(receiver.raw.map((request) => request.body.toString("latin1")).join("\n")).not.toContain(canary);
});
