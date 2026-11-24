import { z } from "zod";

// ADR-0150: an Owner buys a paid plan on the payment provider's hosted checkout; the card never passes through the
// Agora. Without a payment provider configured, these routes answer 404.

/** The plans sold by checkout: the catalog's plans with a monthly price (ADR-0149). */
export const PaidPlanName = z.enum(["starter", "growth", "scale"]);

/** Body of `POST /billing/checkout`. */
export const PlanCheckoutBody = z.strictObject({ plan: PaidPlanName });
export type PlanCheckoutBody = z.infer<typeof PlanCheckoutBody>;

/** Response of `POST /billing/checkout`: the provider's page, where the browser goes next. */
export const PlanCheckoutResponse = z.strictObject({ url: z.url() });
export type PlanCheckoutResponse = z.infer<typeof PlanCheckoutResponse>;

/** Query of `GET /billing/checkout/return`, where the provider sends the browser back. */
export const CheckoutReturnQuery = z.strictObject({ outcome: z.enum(["success", "canceled"]) });
