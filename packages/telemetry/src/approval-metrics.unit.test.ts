import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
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
