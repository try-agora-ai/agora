import { type Deps, receivePaymentEvent } from "@agora/domain";
import { recordCreditEntries, recordPaymentWebhook, recordPlanTransition } from "@agora/telemetry";
import { bodyLimit } from "hono/body-limit";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";

/**
 * ADR-0150: the webhooks of the payment provider (Stripe): no session, only its signature over the exact body, checked
 * before anything is read; an invalid one is answered 400 and changes nothing. A verified event is answered 200
 * whatever became of it, so the provider does not retry what changes nothing; a failure is a 500, which it retries.
 * ADR-0152: an event of a cycle the workspace has not opened yet is a 409, which it retries too, after the renewal.
 */
export const paymentWebhookRoutes = (deps: Deps) =>
  factory.createApp().post(
    "/webhooks",
    // Public and without a session: a body larger than any real one is refused before it is read.
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => problem(c, { status: 413, code: "bad_request", title: "Body too large" }),
    }),
    async (c) => {
      const payments = deps.payments;
      if (payments === undefined) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const event = await payments.readWebhook(await c.req.text(), {
        signature: c.req.header("stripe-signature") ?? null,
      });
      if (event === null) {
        recordPaymentWebhook("unknown", "refused");
        c.get("logger").warn("payment webhook refused", { reason: "signature" });
        return problem(c, { status: 400, code: "bad_request", title: "Invalid signature" });
      }
      const received = await receivePaymentEvent({ ...deps, logger: c.get("logger") }, event);
      recordPaymentWebhook(event.kind, received.result);
      recordCreditEntries(received.entries);
      if (received.statusChange) recordPlanTransition("stripe", received.statusChange.to);
      if (received.result === "too_early") {
        return problem(c, { status: 409, code: "payment_event_too_early", title: "Event ahead of its cycle" });
      }
      return c.body(null, 200);
    },
  );
