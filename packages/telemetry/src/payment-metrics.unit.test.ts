import { expect, it } from "vitest";
import { recordPaymentWebhook } from "./payment-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const counted = recordMetricsInMemory();

// fails if: the webhooks are not counted by the event's kind and result, or the count carries anything else
it("each payment webhook is counted by its event's kind and result, and by nothing else", async () => {
  recordPaymentWebhook("invoice_paid", "applied");
  recordPaymentWebhook("invoice_paid", "applied");
  recordPaymentWebhook("unknown", "refused");

  expect(await counted("agora.payment.webhook.count")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{webhook}",
      description: "Payment provider webhooks received, by event kind and result",
      points: [
        {
          attributes: { "agora.payment.event.kind": "invoice_paid", "agora.payment.webhook.result": "applied" },
          value: 2,
        },
        { attributes: { "agora.payment.event.kind": "unknown", "agora.payment.webhook.result": "refused" }, value: 1 },
      ],
    },
  ]);
});
