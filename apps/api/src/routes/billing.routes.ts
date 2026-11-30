import {
  AgentCreditCapBody,
  AgentCreditCapParam,
  type AgentCreditCapsResponse,
  AutoTopUpBody,
  type AutoTopUpResponse,
  type BillingOverviewResponse,
  type BillingPortalResponse,
  CheckoutReturnQuery,
  type CreditWarningResponse,
  fromPublicId,
  PlanChangeBody,
  type PlanChangeResponse,
  PlanCheckoutBody,
  type PlanCheckoutResponse,
  type SpendPauseResponse,
  TopUpCheckoutBody,
  type TopUpCheckoutResponse,
  toPublicId,
} from "@agora/contracts";
import {
  type CheckoutDestination,
  changeWorkspacePlan,
  type Deps,
  findAutoTopUp,
  findCreditWarning,
  findSpendPause,
  getBillingOverview,
  listAgentCreditCaps,
  openBillingPortal,
  releaseSpendPause,
  removeAutoTopUp,
  resolveCheckoutReturn,
  setAgentCreditCap,
  setAutoTopUp,
  startPlanCheckout,
  startTopUpCheckout,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/**
 * Where the provider sends the browser back; the web calls the API under /api on its own origin. #1412 (ADR-0172): with
 * the reference of the checkout's return, which the return reads back.
 */
const returnUrls =
  (deps: Pick<Deps, "webOrigin">) =>
  (ref: string): { successUrl: string; cancelUrl: string } => {
    const url = (outcome: "success" | "canceled") =>
      `${deps.webOrigin}/api/billing/checkout/return?${new URLSearchParams({ outcome, ref })}`;
    return { successUrl: url("success"), cancelUrl: url("canceled") };
  };

/** #1412 (ADR-0172): the web's page of each destination of a checkout's return. */
const DESTINATION_PATHS: Record<CheckoutDestination, string> = { billing: "/manage/billing", onboarding: "/" };

/** #1340: where the portal and the checkout send the browser back: Manage → Billing in the web. */
const billingPage = (deps: Pick<Deps, "webOrigin">) => `${deps.webOrigin}/manage/billing`;

/** ADR-0152: whoever may not manage billing gets 404; a workspace without a subscription is told to start one. */
const managed = (c: Context, code: "not_found" | "subscription_required") =>
  code === "not_found"
    ? problem(c, { status: 404, code: "not_found", title: "Not found" })
    : problem(c, { status: 409, code: "subscription_required", title: "No subscription to manage" });

/** ADR-0161: why a top-up was refused. */
const topUpRefused = (
  c: Context,
  code: "not_found" | "invalid_top_up" | "top_up_unavailable" | "subscription_required",
) => {
  switch (code) {
    case "not_found":
    case "subscription_required":
      return managed(c, code);
    case "invalid_top_up":
      return problem(c, { status: 400, code: "validation_failed", title: "Not a top-up this plan sells" });
    case "top_up_unavailable":
      return problem(c, { status: 409, code: "top_up_unavailable", title: "This plan sells no extra credits" });
    default:
      return assertNever(code);
  }
};

function assertNever(value: never): never {
  throw new Error(`unhandled top-up refusal: ${String(value)}`);
}

type AutoTopUpView = Extract<Awaited<ReturnType<typeof findAutoTopUp>>, { ok: true }>["value"];

const autoTopUpBody = (view: AutoTopUpView): AutoTopUpResponse => ({
  autoTopUp: view && {
    thresholdCredits: view.thresholdCredits,
    packCredits: view.packCredits,
    monthlyLimitCredits: view.monthlyLimitCredits,
    pausedReason: view.pausedReason,
    chargedThisMonthCredits: view.chargedThisMonthCredits,
  },
});

/**
 * ADR-0150: an Owner buys a paid plan on the payment provider's hosted checkout. Whoever is not the Owner, or a server
 * without a payment provider, gets 404, as for a route that does not exist. The plan is applied by the provider's
 * webhook, never by the browser's return. ADR-0152: the Owner opens the provider's portal and changes the paid plan.
 * #1340: the Owner reads the workspace's plan, credits and storage; #1378: a Manager too, without the payment data, and
 * sets the agents' credit caps. ADR-0161: the Owner buys a top-up pack and sets
 * the automatic top-up.
 */
export const billingRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    // #1340: Manage → Billing. An Owner or a Manager (`canSeeBilling`, #1378), the payment data only to an Owner;
    // anyone else gets 404. It answers without a payment provider too: the plan is then the operator's, and the page
    // says so.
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
          canManagePayments: view.canManagePayments,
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
    // #1369 (ADR-0164): each agent's credit caps and what it spent, for an Owner or a Manager (`canSeeBilling`, #1378);
    // anyone else, 404.
    .get("/agent-caps", async (c) => {
      const result = await listAgentCreditCaps(deps, c.get("auth"));
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const body: AgentCreditCapsResponse = {
        agents: result.value.map((agent) => ({
          agentId: toPublicId("agent", agent.agentId),
          name: agent.name,
          cap: agent.cap,
          spentTodayCredits: agent.spentTodayCredits,
          spentInCycleCredits: agent.spentInCycleCredits,
        })),
      };
      return c.json(body, 200);
    })
    // #1369 (ADR-0164): an Owner or a Manager sets an agent's caps (`canManageAgentCaps`, #1378); anyone else, or
    // another workspace's agent, 404.
    .put(
      "/agent-caps/:agentId",
      validate("param", AgentCreditCapParam),
      validate("json", AgentCreditCapBody),
      async (c) => {
        const set = await setAgentCreditCap(deps, c.get("auth"), {
          agentId: fromPublicId("agent", c.req.valid("param").agentId) ?? "",
          ...c.req.valid("json"),
        });
        if (!set.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
        return c.body(null, 204);
      },
    )
    // #1370 (ADR-0165): whether the Routines are paused because the workspace spent fast, for an Owner or a Manager
    // (`canSeeBilling`, #1378); anyone else gets 404.
    .get("/spend-pause", async (c) => {
      const result = await findSpendPause(deps, c.get("auth"));
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const pause = result.value;
      const body: SpendPauseResponse = {
        pause:
          pause === null
            ? null
            : {
                pausedAt: pause.pausedAt.toISOString(),
                spentCredits: pause.spentCredits,
                poolCredits: pause.poolCredits,
              },
      };
      return c.json(body, 200);
    })
    // #1370 (ADR-0165): an Owner resumes the Routines with one click (`canManageBilling`), answered 204 also when
    // nothing was paused; anyone else gets 404.
    .post("/spend-pause/release", async (c) => {
      const result = await releaseSpendPause(deps, c.get("auth"));
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      return c.body(null, 204);
    })
    .post("/checkout", validate("json", PlanCheckoutBody), async (c) => {
      const { plan, returnTo } = c.req.valid("json");
      const started = await startPlanCheckout(deps, c.get("auth"), {
        plan,
        returnTo: returnTo ?? "billing",
        returnUrls: returnUrls(deps),
        sessionId: c.get("viewer").sessionId,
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
    .post("/top-ups/checkout", validate("json", TopUpCheckoutBody), async (c) => {
      const started = await startTopUpCheckout(deps, c.get("auth"), {
        credits: c.req.valid("json").credits,
        returnUrls: returnUrls(deps),
        sessionId: c.get("viewer").sessionId,
      });
      if (!started.ok) return topUpRefused(c, started.error.code);
      const body: TopUpCheckoutResponse = { url: started.value.url };
      return c.json(body, 200);
    })
    .get("/auto-top-up", async (c) => {
      const found = await findAutoTopUp(deps, c.get("auth"));
      if (!found.ok) return managed(c, found.error.code);
      return c.json(autoTopUpBody(found.value), 200);
    })
    .put("/auto-top-up", validate("json", AutoTopUpBody), async (c) => {
      const saved = await setAutoTopUp(deps, c.get("auth"), c.req.valid("json"));
      if (!saved.ok) return topUpRefused(c, saved.error.code);
      return c.json(autoTopUpBody(saved.value), 200);
    })
    .delete("/auto-top-up", async (c) => {
      const removed = await removeAutoTopUp(deps, c.get("auth"));
      if (!removed.ok) return managed(c, removed.error.code);
      return c.body(null, 204);
    })
    // The browser coming back from the provider goes to the web; what it paid for arrives by the webhook.
    // #1412 (ADR-0172): the destination is the one the checkout was opened with, for its session, person and workspace
    // only; any other return lands in Work, without a checkout result.
    .get("/checkout/return", validate("query", CheckoutReturnQuery), async (c) => {
      const { outcome, ref } = c.req.valid("query");
      const to = await resolveCheckoutReturn(deps, c.get("auth"), { ref, sessionId: c.get("viewer").sessionId });
      if (to === null) return c.redirect(`${deps.webOrigin}/`, 303);
      return c.redirect(`${deps.webOrigin}${DESTINATION_PATHS[to]}?checkout=${outcome}`, 303);
    });
