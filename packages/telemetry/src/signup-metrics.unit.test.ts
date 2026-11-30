import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordSignUp, recordSignUpRefusal } from "./signup-metrics.ts";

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

// fails if: sign-ups are not counted by path and refusals by reason, or a count carries the address or the person
// (#1413, ADR-0014)
it("sign-ups are counted by path and refusals by reason, and by nothing else", async () => {
  recordSignUp("new");
  recordSignUp("new");
  recordSignUp("invite");
  recordSignUpRefusal("trial_already_used");
  recordSignUpRefusal("rate_limited");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        attributes: point.attributes,
        value: point.value,
      })),
    );
  expect(points).toEqual([
    { name: "agora.signup.count", attributes: { "agora.signup.path": "new" }, value: 2 },
    { name: "agora.signup.count", attributes: { "agora.signup.path": "invite" }, value: 1 },
    {
      name: "agora.signup.refusal.count",
      attributes: { "agora.signup.refusal_reason": "trial_already_used" },
      value: 1,
    },
    { name: "agora.signup.refusal.count", attributes: { "agora.signup.refusal_reason": "rate_limited" }, value: 1 },
  ]);
});
