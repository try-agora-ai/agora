import type { BillingOverviewResponse } from "@agora/contracts";
import { CreditCard } from "lucide-react";
import { type ReactNode, useCallback, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  changeBillingPlan,
  fetchBillingOverview,
  openBillingPortal,
  type Refused,
  startPlanCheckout,
} from "@/lib/api.ts";
import { creditsText, formatCredits } from "@/lib/credits.ts";
import { formatDate } from "@/lib/date-format.ts";
import { readFailureText } from "@/lib/read-failure.ts";
import { AgentCreditCaps } from "./agent-credit-caps.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { SpendPause } from "./spend-pause.tsx";

type Overview = BillingOverviewResponse;
type PaidPlan = NonNullable<Overview["payments"]>["plans"][number]["plan"];

type Props = {
  client: ApiClient;
  workspaceName: string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** Where the browser goes for the payment provider's pages; the tests keep it in the page. */
  goTo?: (url: string) => void;
  /** What the address said on the way back from the checkout (ADR-0150): `?checkout=success` or `canceled`. */
  checkoutOutcome?: string | null;
};

type Loaded = { kind: "loading" } | { kind: "loaded"; overview: Overview } | { kind: "failed"; message: string };

// Stryker disable next-line ObjectLiteral: any state but "loaded" and "failed" draws the same loading state.
const LOADING: Loaded = {
  // Stryker disable next-line StringLiteral: any kind but "loaded" and "failed" draws the same loading state.
  kind: "loading",
};

export const PLAN_NAME: Record<Overview["plan"], string> = {
  trial: "Trial",
  starter: "Starter",
  growth: "Growth",
  scale: "Scale",
  enterprise: "Enterprise",
  internal: "No plan",
};

const STATUS_NAME: Record<Overview["status"], string> = {
  trial: "Trial",
  active: "Active",
  past_due: "Past due",
  held: "On hold",
  canceled: "Canceled",
};

const GRANT_NAME: Record<Overview["grants"][number]["kind"], string> = {
  plan_monthly: "Plan credits",
  promotional: "Promotional credits",
  top_up: "Top-up",
  operator_adjustment: "Adjustment",
};

const GB = 1_000_000_000;

/** Decimal units, as the plans' limits are written: "750 MB", "1.2 GB", "10 GB". */
function bytesText(bytes: number): string {
  if (bytes >= GB) return `${Math.round((bytes / GB) * 10) / 10} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return `${Math.max(bytes === 0 ? 0 : 1, Math.round(bytes / 1_000))} KB`;
}

const chunksText = (chunks: number) => `${chunks.toLocaleString("en-US")} ${chunks === 1 ? "chunk" : "chunks"}`;
const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US")}`;

/** A share as a percent for a bar, at most a full one; something used shows at least a sliver. */
const percent = (used: number, of: number) =>
  of <= 0 ? 0 : Math.min(100, Math.max((used / of) * 100, used > 0 ? 2 : 0));

/**
 * Manage → Billing (#1340, Dust's Admin → Subscription as reference): the workspace's plan and its status, the cycle,
 * the credits left and how much of the grants in force is used, each grant with its expiry, and the storage against
 * the plan's limits; with a payment provider, subscribing, changing the plan and its portal. Owners and (#1378)
 * Managers reach it, a Manager without the payment data nor its actions; the API answers 404 to anyone else.
 */
export function WorkspaceBilling({
  client,
  workspaceName,
  onSignedOut,
  banner,
  goTo = (url) => window.location.assign(url),
  checkoutOutcome = null,
}: Props) {
  const [loaded, setLoaded] = useState<Loaded>(LOADING);
  const reading = useReadRetry(
    useCallback(
      (signal: AbortSignal) => {
        setLoaded(LOADING);
        return fetchBillingOverview(client, signal);
      },
      [client],
    ),
    (result) => {
      if (result.ok) setLoaded({ kind: "loaded", overview: result.value });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setLoaded({ kind: "failed", message: readFailureText(result.failure) });
    },
  );

  return (
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-4 pt-12 pb-8 sm:px-7">
      <LibraryHeading
        title="Billing"
        description={`The plan of ${workspaceName}, its credits and its storage. Agents spend credits as they work, by what each call to a model costs.`}
      />
      {banner}
      {checkoutOutcome === "success" && (
        <p role="status" className="rounded-xl border border-border px-4 py-3 text-13">
          Payment received. The plan changes here once the payment provider confirms it, usually within a minute.
        </p>
      )}
      {loaded.kind !== "loaded" ? (
        <LibraryListContent
          noun="billing"
          error={loaded.kind === "failed" ? loaded.message : null}
          pending={reading.pending}
          onRetry={reading.retry}
        />
      ) : (
        <BillingContent overview={loaded.overview} client={client} goTo={goTo} onSignedOut={onSignedOut} />
      )}
    </div>
  );
}

function BillingContent({
  overview,
  client,
  goTo,
  onSignedOut,
}: {
  overview: Overview;
  client: ApiClient;
  goTo: (url: string) => void;
  onSignedOut: () => void;
}) {
  const internal = overview.plan === "internal";
  return (
    <>
      {/* #1370 (ADR-0165): the Routines paused for spending fast, never on a workspace without a plan of its own. */}
      {!internal && <SpendPause client={client} onSignedOut={onSignedOut} canResume={overview.canManagePayments} />}
      <PlanSummary overview={overview} />
      {internal && overview.grants.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-xl border border-border px-6 text-center text-sm text-muted-foreground">
          <CreditCard aria-hidden className="size-5" />
          This workspace has no plan yet, so its agents work without a credit limit.
        </div>
      ) : (
        <Credits overview={overview} />
      )}
      {/* #1369 (ADR-0164): a workspace without a plan of its own is never held by a cap. */}
      {!internal && <AgentCreditCaps client={client} onSignedOut={onSignedOut} />}
      <Storage storage={overview.storage} />
      {/* #1378: subscribing, the plan and the portal stay with the Owner. */}
      {overview.canManagePayments && (
        <Actions overview={overview} client={client} goTo={goTo} onSignedOut={onSignedOut} />
      )}
    </>
  );
}

/**
 * #1352 (ADR-0157): a Trial is over when its credits no longer cover a new Run, by what is left or by its 30 days;
 * new Runs stop then (ADR-0151), and the way on is a plan. The server decides it by the admission's rule.
 */
const trialOver = (overview: Overview) => overview.status === "trial" && !overview.credits.coversNewRun;

/** What the plan's status asks of the Owner, if anything; a Manager (#1378) is told to ask an Owner. */
function statusNotice(overview: Overview): string | null {
  const since = overview.pastDueSince === null ? null : formatDate(new Date(overview.pastDueSince));
  const ends = overview.cycle === null ? null : formatDate(new Date(overview.cycle.endsAt));
  const pays = overview.canManagePayments;
  switch (overview.status) {
    case "trial":
      if (trialOver(overview))
        return `The trial is over, so agents can't start new runs. ${pays ? "Subscribe to a plan to continue." : "Ask an Owner to subscribe to a plan."}`;
      // In shadow a Trial past its days still starts Runs: nothing to warn of then.
      if (overview.cycle === null || new Date(overview.cycle.endsAt).getTime() <= Date.now()) return null;
      return `The trial ends on ${ends}. ${pays ? "Subscribe to a plan" : "Ask an Owner to subscribe to a plan"} to keep agents working after it.`;
    case "past_due":
      return `A payment failed${since ? ` on ${since}` : ""}. ${pays ? "Update the card in the billing portal" : "Ask an Owner to update the card"} before the grace period ends.`;
    case "held":
      return `Payment is overdue, so agents can't start new runs. ${pays ? "Update the card in the billing portal" : "Ask an Owner to update the card"} to resume.`;
    case "canceled":
      return `The subscription was canceled. The credits already paid for last${ends ? ` until ${ends}` : " until the end of the cycle"}.`;
    default:
      return null;
  }
}

function PlanSummary({ overview }: { overview: Overview }) {
  const notice = statusNotice(overview);
  const alarming = overview.status === "past_due" || overview.status === "held" || trialOver(overview);
  return (
    <section aria-label="Plan" className="flex flex-col gap-3 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">Plan</span>
        {overview.plan !== "internal" && (
          <Badge variant={alarming ? "destructive" : "secondary"}>{STATUS_NAME[overview.status]}</Badge>
        )}
      </div>
      <span className="text-26 font-semibold">{PLAN_NAME[overview.plan]}</span>
      {overview.cycle !== null && (
        <span className="text-13 text-muted-foreground">
          Current cycle: {formatDate(new Date(overview.cycle.startedAt))} to{" "}
          {formatDate(new Date(overview.cycle.endsAt))}
        </span>
      )}
      {notice !== null && (
        <p role={alarming ? "alert" : undefined} className={alarming ? "text-13 text-destructive" : "text-13"}>
          {notice}
        </p>
      )}
    </section>
  );
}

function Meter({ label, used, of, text }: { label: string; used: number; of: number | null; text: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-3 text-13">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">{text}</span>
      </span>
      {of !== null && (
        <span aria-hidden className="h-1.5 rounded-full bg-muted">
          <span
            className={`block h-1.5 rounded-full ${used > of ? "bg-destructive" : "bg-primary"}`}
            style={{ width: `${percent(used, of)}%` }}
          />
        </span>
      )}
    </div>
  );
}

/**
 * Grants have no public id: each is keyed by what it is, and a second grant equal in all of it by how many came before,
 * which holds while the list is read once and never reordered.
 */
function keyed(grants: Overview["grants"]) {
  const seen = new Map<string, number>();
  return grants.map((item) => {
    const base = `${item.kind}:${item.expiresAt}:${item.amountMillicredits}:${item.remainingMillicredits}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: `${base}:${count}`, item };
  });
}

function Credits({ overview }: { overview: Overview }) {
  const { credits, grants } = overview;
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-xs font-medium text-muted-foreground">
          Credits available
        </h2>
        <span className={`text-26 font-semibold ${credits.availableMillicredits < 0 ? "text-destructive" : ""}`}>
          {formatCredits(credits.availableMillicredits)}
        </span>
        {credits.reservedMillicredits > 0 && (
          <span className="text-xs text-muted-foreground">
            {creditsText(credits.reservedMillicredits)} held by agents at work
          </span>
        )}
      </div>
      {overview.payments?.autoTopUpHeld && (
        // ADR-0161: a charge whose fate the payment provider never told holds the automatic top-up until Agora's team
        // settles it with the provider; no other charge is made meanwhile.
        <p role="status" className="text-13 text-muted-foreground">
          Automatic top-up is on hold while a charge is checked with the payment provider. No new charge is made until
          it's settled.
        </p>
      )}
      {credits.cycleGrantedMillicredits > 0 && (
        <Meter
          label="Used of this cycle's credits"
          used={credits.cycleUsedMillicredits}
          of={credits.cycleGrantedMillicredits}
          text={`${formatCredits(credits.cycleUsedMillicredits)} of ${creditsText(credits.cycleGrantedMillicredits)}`}
        />
      )}
      {grants.length > 0 && (
        <ul aria-label="Credit grants" className="flex flex-col divide-y divide-border border-t border-border">
          {keyed(grants).map(({ key, item: grant }) => (
            <li key={key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5 text-13">
              <span className="font-medium">{GRANT_NAME[grant.kind]}</span>
              <span className="text-muted-foreground">
                {formatCredits(grant.remainingMillicredits)} of {creditsText(grant.amountMillicredits)} left
                {grant.expiresAt === null ? ", no expiry" : `, until ${formatDate(new Date(grant.expiresAt))}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Storage({ storage }: { storage: Overview["storage"] }) {
  const headingId = useId();
  const limitText = (used: string, limit: string | null) =>
    limit === null ? `${used}, no limit` : `${used} of ${limit}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <h2 id={headingId} className="text-sm font-medium">
        Storage
      </h2>
      <Meter
        label="Files"
        used={storage.storedFileBytes}
        of={storage.storedFileBytesLimit}
        text={limitText(
          bytesText(storage.storedFileBytes),
          storage.storedFileBytesLimit === null ? null : bytesText(storage.storedFileBytesLimit),
        )}
      />
      <Meter
        label="Indexed knowledge"
        used={storage.indexedChunks}
        of={storage.indexedChunksLimit}
        text={limitText(
          chunksText(storage.indexedChunks),
          storage.indexedChunksLimit === null ? null : chunksText(storage.indexedChunksLimit),
        )}
      />
      <span className="text-xs text-muted-foreground">Measured once a day.</span>
    </section>
  );
}

function Actions({
  overview,
  client,
  goTo,
  onSignedOut,
}: {
  overview: Overview;
  client: ApiClient;
  goTo: (url: string) => void;
  onSignedOut: () => void;
}) {
  const headingId = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const payments = overview.payments;
  if (payments === null) {
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-1 rounded-xl border border-border p-4">
        <h2 id={headingId} className="text-sm font-medium">
          Change the plan
        </h2>
        <p className="text-13 text-muted-foreground">
          Plans aren't sold in the app here yet. To change the plan or add credits, contact the Agora team.
        </p>
      </section>
    );
  }
  // ADR-0152: a plan change needs the provider's live subscription; without one, the Owner subscribes by checkout.
  const subscribedPlan = payments.subscribedPlan;
  const current = subscribedPlan !== null;

  const run = async (key: string, action: () => Promise<{ ok: true; url: string } | { ok: false; text: string }>) => {
    setBusy(key);
    setMessage(null);
    const done = await action();
    setBusy(null);
    if (done.ok) goTo(done.url);
    else setMessage({ text: done.text, error: true });
  };

  const failureText = (result: Refused | { ok: false; failure: ApiFailure }) => {
    if (result.failure === "refused") {
      return result.code === "subscription_required"
        ? "This workspace has no subscription to manage yet. Subscribe to a plan first."
        : "Billing changed meanwhile. Reload the page and try again.";
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return "";
    }
    return readFailureText(result.failure);
  };

  const subscribe = (plan: PaidPlan) =>
    run(plan, async () => {
      const result = await startPlanCheckout(client, plan);
      return result.ok ? { ok: true, url: result.value.url } : { ok: false, text: failureText(result) };
    });

  const portal = () =>
    run("portal", async () => {
      const result = await openBillingPortal(client);
      return result.ok ? { ok: true, url: result.value.url } : { ok: false, text: failureText(result) };
    });

  const change = async (plan: PaidPlan) => {
    setBusy(plan);
    setMessage(null);
    const result = await changeBillingPlan(client, plan);
    setBusy(null);
    if (!result.ok) {
      setMessage({ text: failureText(result), error: true });
      return;
    }
    const when = result.value.when;
    setMessage({
      error: false,
      text:
        when === "now"
          ? "The plan changes as soon as the payment for the rest of this cycle goes through."
          : when === "period_end"
            ? "The plan changes when this cycle ends."
            : "The subscription is already on this plan.",
    });
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="text-sm font-medium">
          {current ? "Change the plan" : "Subscribe to a plan"}
        </h2>
        {payments.customer && (
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={portal}>
            Manage payment and invoices
          </Button>
        )}
      </div>
      <ul aria-label="Plans" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {payments.plans.map((offer) => {
          const isCurrent = subscribedPlan === offer.plan;
          return (
            <li key={offer.plan} className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <span className="text-sm font-medium">{PLAN_NAME[offer.plan]}</span>
              <span className="text-13 text-muted-foreground">
                {dollars(offer.monthlyPriceUsdCents)} a month, {offer.credits.toLocaleString("en-US")} credits
              </span>
              <Button
                size="sm"
                variant={isCurrent ? "outline" : "default"}
                disabled={busy !== null || isCurrent}
                aria-label={`${current ? "Switch to" : "Subscribe to"} ${PLAN_NAME[offer.plan]}`}
                onClick={() => (current ? change(offer.plan) : subscribe(offer.plan))}
              >
                {isCurrent ? "Current plan" : current ? "Switch" : "Subscribe"}
              </Button>
            </li>
          );
        })}
      </ul>
      {message !== null && (
        <p role={message.error ? "alert" : "status"} className={message.error ? "text-13 text-destructive" : "text-13"}>
          {message.text}
        </p>
      )}
    </section>
  );
}
