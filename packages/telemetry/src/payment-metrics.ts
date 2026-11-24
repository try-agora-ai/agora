import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_PAYMENT_EVENT_KIND,
  ATTR_AGORA_PAYMENT_WEBHOOK_RESULT,
  METRIC_PAYMENT_WEBHOOK_COUNT,
} from "./names.ts";

// ADR-0150: each webhook of the payment provider, by the event's kind and what became of it.

let webhooks: Counter | undefined;

/**
 * One webhook of the payment provider: `kind` is ours (`invoice_paid`, `checkout_completed`, `ignored`, or `unknown`
 * when the signature was refused), `result` what became of it. No workspace, customer nor amount (ADR-0014).
 */
export function recordPaymentWebhook(kind: string, result: string): void {
  webhooks ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_PAYMENT_WEBHOOK_COUNT, {
    unit: "{webhook}",
    description: "Payment provider webhooks received, by event kind and result",
  });
  webhooks.add(1, { [ATTR_AGORA_PAYMENT_EVENT_KIND]: kind, [ATTR_AGORA_PAYMENT_WEBHOOK_RESULT]: result });
}
