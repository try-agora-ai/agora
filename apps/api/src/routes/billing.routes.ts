import {
  type BillingOverviewResponse,
  type BillingPortalResponse,
  CheckoutReturnQuery,
  type CreditWarningResponse,
  PlanChangeBody,
  type PlanChangeResponse,
  PlanCheckoutBody,
  type PlanCheckoutResponse,
} from "@agora/contracts";
import {
  changeWorkspacePlan,
  type Deps,
  findCreditWarning,
  getBillingOverview,
  openBillingPortal,
  startPlanCheckout,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/** Where the provider sends the browser back; the web calls the API under /api on its own origin. */
const returnUrl = (deps: Pick<Deps, "webOrigin">, outcome: "success" | "canceled") =>
  `${deps.webOrigin}/api/billing/checkout/return?outcome=${outcome}`;

/** #1340: where the portal and the checkout send the browser back: Manage → Billing in the web. */
const billingPage = (deps: Pick<Deps, "webOrigin">) => `${deps.webOrigin}/manage/billing`;

/** ADR-0152: whoever may not manage billing gets 404; a workspace without a subscription is told to start one. */
const managed = (c: Context, code: "not_found" | "subscription_required") =>
  code === "not_found"
    ? problem(c, { status: 404, code: "not_found", title: "Not found" })
    : problem(c, { status: 409, code: "subscription_required", title: "No subscription to manage" });

/**
 * ADR-0150: an Owner buys a paid plan on the payment provider's hosted checkout. Whoever is not the Owner, or a server
 * without a payment provider, gets 404, as for a route that does not exist. The plan is applied by the provider's
 * webhook, never by the browser's return. ADR-0152: the Owner opens the provider's portal and changes the paid plan.
 * #1340: the Owner reads the workspace's plan, credits and storage.
 */
export const billingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    // #1340: Manage → Billing. Only an Owner (`canSeeBilling`); anyone else gets 404. It answers without a payment
    // provider too: the plan is then the operator's, and the page says so.
    .get(
      // Stryker disable next-line StringLiteral: mounted at /billing, "/" and "" are the same path to Hono.
      "/",
      async (c) => {
        const result = await getBillingOverview(deps, c.get("auth"));
        if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
        const view = result.value;
        const body: BillingOverviewResponse = {
          plan: view.plan,
          status: view.status,
          cycle:
            view.cycleStartedAt === null || view.cycleEndsAt === null
              ? null
              : { startedAt: view.cycleStartedAt.toISOString(), endsAt: view.cycleEndsAt.toISOString() },
          pastDueSince: view.pastDueSince?.toISOString() ?? null,
          credits: view.credits,
          grants: view.grants.map((grant) => ({
            kind: grant.kind,
            amountMillicredits: grant.amountMillicredits,
            remainingMillicredits: grant.remainingMillicredits,
            expiresAt: grant.expiresAt?.toISOString() ?? null,
          })),
          storage: view.storage,
          payments: view.payments,
        };
        return c.json(body, 200);
      },
    )
    // #1351 (ADR-0160): the band of the web, the share of the cycle's pool reached now. An Owner or a Manager
    // (`canSeeUsage`); anyone else gets 404.
    .get("/warning", async (c) => {
      const result = await findCreditWarning(deps, c.get("auth"));
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const body: CreditWarningResponse = { threshold: result.value.threshold };
      return c.json(body, 200);
    })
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
      const opened = await openBillingPortal(deps, c.get("auth"), { returnUrl: billingPage(deps) });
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
      c.redirect(`${billingPage(deps)}?checkout=${c.req.valid("query").outcome}`, 303),
    );
