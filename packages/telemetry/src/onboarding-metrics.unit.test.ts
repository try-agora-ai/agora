import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import {
  recordLifecycleEmail,
  recordOnboardingActivated,
  recordOnboardingFirstValue,
  recordOnboardingStep,
} from "./onboarding-metrics.ts";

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

// fails if: a lifecycle email is not counted by kind and outcome, the signals are not counted, the first value loses
// its time since the workspace was created, a first-run step is not counted by step and outcome (#1412), or any count carries a workspace, a person or an address (ADR-0014)
it("lifecycle emails count by kind and outcome, and the two signals by nothing but themselves", async () => {
  recordLifecycleEmail("welcome", "sent");
  recordLifecycleEmail("welcome", "sent");
  recordLifecycleEmail("trial_ended", "not_sent");
  recordOnboardingFirstValue(420);
  recordOnboardingActivated();
  recordOnboardingStep("knowledge", "skipped");
  recordOnboardingStep("knowledge", "skipped");
  recordOnboardingStep("plan", "done");

  const { resourceMetrics } = await reader.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        unit: metric.descriptor.unit,
        attributes: point.attributes,
        value: typeof point.value === "number" ? point.value : { count: point.value.count, sum: point.value.sum },
      })),
    );
  expect(points).toEqual([
    {
      name: "agora.onboarding.lifecycle_email.count",
      unit: "{email}",
      attributes: {
        "agora.onboarding.lifecycle_email.kind": "welcome",
        "agora.onboarding.lifecycle_email.outcome": "sent",
      },
      value: 2,
    },
    {
      name: "agora.onboarding.lifecycle_email.count",
      unit: "{email}",
      attributes: {
        "agora.onboarding.lifecycle_email.kind": "trial_ended",
        "agora.onboarding.lifecycle_email.outcome": "not_sent",
      },
      value: 1,
    },
    { name: "agora.onboarding.first_value", unit: "s", attributes: {}, value: { count: 1, sum: 420 } },
    { name: "agora.onboarding.activated", unit: "{workspace}", attributes: {}, value: 1 },
    {
      name: "agora.onboarding.step.count",
      unit: "{step}",
      attributes: { "agora.onboarding.step": "knowledge", "agora.onboarding.step_outcome": "skipped" },
      value: 2,
    },
    {
      name: "agora.onboarding.step.count",
      unit: "{step}",
      attributes: { "agora.onboarding.step": "plan", "agora.onboarding.step_outcome": "done" },
      value: 1,
    },
  ]);
});
