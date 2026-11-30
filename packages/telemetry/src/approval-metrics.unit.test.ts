import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { expect, it } from "vitest";
import { recordActionEnd, recordApprovalDecision } from "./approval-metrics.ts";

class TestReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const reader = new TestReader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
const spans = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spans)] });
// The context manager, so the activity's span is the active one, as in the worker.
provider.register();

// fails if: a decision of an approval or the end of an action is not counted by its decision or state, the time to
// the decision is not recorded in seconds, or any of them carries anything else: the workspace, the Room, the run, the
// Tool, an argument (#386)
it("approvals count by decision with the time to it, and actions by state, with nothing else", async () => {
  recordApprovalDecision({ decision: "approved", waitedMs: 1500 });
  recordApprovalDecision({ decision: "declined", waitedMs: 500 });
  recordApprovalDecision({ decision: "expired", waitedMs: 2000 });
  recordActionEnd("executed");
  recordActionEnd("not_allowed");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        unit: metric.descriptor.unit,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toMatchObject([
    {
      name: "agora.approval.count",
      unit: "{approval}",
      attributes: { "agora.approval.decision": "approved" },
      value: 1,
    },
    {
      name: "agora.approval.count",
      unit: "{approval}",
      attributes: { "agora.approval.decision": "declined" },
      value: 1,
    },
    {
      name: "agora.approval.count",
      unit: "{approval}",
      attributes: { "agora.approval.decision": "expired" },
      value: 1,
    },
    { name: "agora.approval.wait", unit: "s", attributes: {}, value: { count: 3, sum: 4 } },
    { name: "agora.action.count", unit: "{action}", attributes: { "agora.action.status": "executed" }, value: 1 },
    { name: "agora.action.count", unit: "{action}", attributes: { "agora.action.status": "not_allowed" }, value: 1 },
  ]);
  expect(points).toHaveLength(6);
});

// fails if: an approved write the server refused with 403 or 429, or for an operation it no longer has, leaves the
// activity's span without how the call ended, or one that ended otherwise gets an outcome it did not have (#1402)
it("an action that ended with a call outcome says it on the activity's span", () => {
  const tracer = provider.getTracer("test");
  tracer.startActiveSpan("RunActivity:executeAction", (span) => {
    recordActionEnd("failed", "rate_limited");
    span.end();
  });
  tracer.startActiveSpan("RunActivity:executeAction", (span) => {
    recordActionEnd("not_allowed");
    span.end();
  });

  expect(spans.getFinishedSpans().map((span) => span.attributes)).toEqual([
    { "agora.tool.outcome": "rate_limited" },
    {},
  ]);
});
