import {
  type BillingPortalResponse,
  CheckoutReturnQuery,
  PlanChangeBody,
  type PlanChangeResponse,
  PlanCheckoutBody,
  type PlanCheckoutResponse,
} from "@agora/contracts";
import { changeWorkspacePlan, type Deps, openBillingPortal, startPlanCheckout } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/** Where the provider sends the browser back; the web calls the API under /api on its own origin. */
const returnUrl = (deps: Pick<Deps, "webOrigin">, outcome: "success" | "canceled") =>
  `${deps.webOrigin}/api/billing/checkout/return?outcome=${outcome}`;

/** Where the portal sends the browser back: the workspace's usage in the web. */
const portalReturnUrl = (deps: Pick<Deps, "webOrigin">) => `${deps.webOrigin}/manage/usage`;

/** ADR-0152: whoever may not manage billing gets 404; a workspace without a subscription is told to start one. */
const managed = (c: Context, code: "not_found" | "subscription_required") =>
  code === "not_found"
    ? problem(c, { status: 404, code: "not_found", title: "Not found" })
    : problem(c, { status: 409, code: "subscription_required", title: "No subscription to manage" });

/**
 * ADR-0150: an Owner buys a paid plan on the payment provider's hosted checkout. Whoever is not the Owner, or a server
 * without a payment provider, gets 404, as for a route that does not exist. The plan is applied by the provider's
 * webhook, never by the browser's return. ADR-0152: the Owner opens the provider's portal and changes the paid plan.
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
    .post("/portal", async (c) => {
      const opened = await openBillingPortal(deps, c.get("auth"), { returnUrl: portalReturnUrl(deps) });
      if (!opened.ok) return managed(c, opened.error.code);
      const body: BillingPortalResponse = { url: opened.value.url };
      return c.json(body, 200);
    })
    .post("/plan", validate("json", PlanChangeBody), async (c) => {
      const changed = await changeWorkspacePlan(deps, c.get("auth"), { plan: c.req.valid("json").plan });
      if (!changed.ok) return managed(c, changed.error.code);
      const body: PlanChangeResponse = { when: changed.value.when };
      return c.json(body, 200);
    })
    // The browser coming back from the provider goes to the web; what it paid for arrives by the webhook.
    .get("/checkout/return", validate("query", CheckoutReturnQuery), (c) =>
      c.redirect(`${deps.webOrigin}/manage/usage?checkout=${c.req.valid("query").outcome}`, 303),
    );
