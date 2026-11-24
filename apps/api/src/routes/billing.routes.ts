import { CheckoutReturnQuery, PlanCheckoutBody, type PlanCheckoutResponse } from "@agora/contracts";
import { type Deps, startPlanCheckout } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/** Where the provider sends the browser back; the web calls the API under /api on its own origin. */
const returnUrl = (deps: Pick<Deps, "webOrigin">, outcome: "success" | "canceled") =>
  `${deps.webOrigin}/api/billing/checkout/return?outcome=${outcome}`;

/**
 * ADR-0150: an Owner buys a paid plan on the payment provider's hosted checkout. Whoever is not the Owner, or a server
 * without a payment provider, gets 404, as for a route that does not exist. The plan is applied by the provider's
 * webhook, never by the browser's return.
 */
export const billingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post("/checkout", validate("json", PlanCheckoutBody), async (c) => {
      const started = await startPlanCheckout(deps, c.get("auth"), {
        plan: c.req.valid("json").plan,
        successUrl: returnUrl(deps, "success"),
        cancelUrl: returnUrl(deps, "canceled"),
      });
      if (!started.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const body: PlanCheckoutResponse = { url: started.value.url };
      return c.json(body, 200);
    })
    // The browser coming back from the provider goes to the web; what it paid for arrives by the webhook.
    .get("/checkout/return", validate("query", CheckoutReturnQuery), (c) =>
      c.redirect(`${deps.webOrigin}/manage/usage?checkout=${c.req.valid("query").outcome}`, 303),
    );
