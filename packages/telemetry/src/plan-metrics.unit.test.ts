import { expect, it } from "vitest";
import { recordPlanTransition } from "./plan-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const counted = recordMetricsInMemory();

// fails if: the plan transitions are not counted by source and status reached, or the count carries anything else
it("each plan transition is counted by its source and the status reached, and by nothing else", async () => {
  recordPlanTransition("stripe", "past_due");
  recordPlanTransition("stripe", "past_due");
  recordPlanTransition("system", "held");

  expect(await counted("agora.billing.plan.transition.count")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{transition}",
      description: "Workspace plan transitions, by source and status reached",
      points: [
        {
          attributes: { "agora.billing.plan.transition.source": "stripe", "agora.billing.plan.status": "past_due" },
          value: 2,
        },
        {
          attributes: { "agora.billing.plan.transition.source": "system", "agora.billing.plan.status": "held" },
          value: 1,
        },
      ],
    },
  ]);
});
