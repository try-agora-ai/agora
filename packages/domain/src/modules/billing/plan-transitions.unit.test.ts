import { expect, it } from "vitest";
import { nextPlanState, type PlanFact, type PlanState } from "./plan-transitions.ts";

// ADR-0152: every change of a workspace's plan, by the operator, the payment provider or the grace sweep, is decided
// here, without the provider and without the database.

const JAN10 = new Date("2027-01-10T00:00:00.000Z");
const JAN25 = new Date("2027-01-25T12:00:00.000Z");
const JAN26 = new Date("2027-01-26T00:00:00.000Z");
const FEB10 = new Date("2027-02-10T00:00:00.000Z");
const FEB12 = new Date("2027-02-12T00:00:00.000Z");
const FEB17 = new Date("2027-02-17T00:00:00.000Z");
const MAR10 = new Date("2027-03-10T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const starterJan: PlanState = {
  plan: "starter",
  status: "active",
  cycleStartedAt: JAN10,
  cycleEndsAt: FEB10,
  pastDueSince: null,
  planChangedAt: null,
};
/** Starter to Growth on Jan 25 at noon, paid by the proration `in_up`. */
const upgrade = { plan: "growth", fromPlan: "starter", changedAt: JAN25, invoiceId: "in_up" } as const;
const pastDue: PlanState = { ...starterJan, status: "past_due", pastDueSince: FEB10 };

const iso = (state: PlanState | null) =>
  state && {
    ...state,
    cycleStartedAt: state.cycleStartedAt.toISOString(),
    cycleEndsAt: state.cycleEndsAt.toISOString(),
    pastDueSince: state.pastDueSince?.toISOString() ?? null,
    planChangedAt: state.planChangedAt?.toISOString() ?? null,
  };

function decide(state: PlanState | null, fact: PlanFact) {
  const transition = nextPlanState(state, fact);
  return {
    next: transition.next === null ? null : iso(transition.next),
    tooEarly: transition.tooEarly,
    grant: transition.grant && { ...transition.grant, expiresAt: transition.grant.expiresAt.toISOString() },
  };
}

// fails if: the first paid invoice does not put the workspace on its plan, active, with the invoice's period as the
// cycle and the cycle's credits under the operator's cycle key (ADR-0149)
it("a first paid invoice starts the plan and grants its cycle under the cycle key", () => {
  expect(
    decide(null, { kind: "cycle_paid", plan: "starter", periodStart: JAN10, periodEnd: FEB10, at: JAN10 }),
  ).toEqual({
    next: {
      plan: "starter",
      status: "active",
      cycleStartedAt: "2027-01-10T00:00:00.000Z",
      cycleEndsAt: "2027-02-10T00:00:00.000Z",
      pastDueSince: null,
      planChangedAt: null,
    },
    tooEarly: false,
    grant: {
      plan: "starter",
      kind: "plan_monthly",
      idempotencyKey: "plan_cycle:starter:2027-01-10T00:00:00.000Z",
      millicredits: 10_000_000,
      expiresAt: "2027-02-10T00:00:00.000Z",
    },
  });
});

// fails if: a renewal does not open the next cycle, or a downgrade paid at the renewal does not take effect then
it.each<{ plan: "starter" | "growth" }>([{ plan: "starter" }, { plan: "growth" }])(
  "a renewal invoice on $plan opens the next cycle and grants it once",
  ({ plan }) => {
    const growthJan = { ...starterJan, plan: "growth" as const };
    const result = decide(growthJan, { kind: "cycle_paid", plan, periodStart: FEB10, periodEnd: MAR10, at: FEB10 });
    expect(result.next).toEqual({
      plan,
      status: "active",
      cycleStartedAt: "2027-02-10T00:00:00.000Z",
      cycleEndsAt: "2027-03-10T00:00:00.000Z",
      pastDueSince: null,
      planChangedAt: null,
    });
    expect(result.grant?.idempotencyKey).toBe(`plan_cycle:${plan}:2027-02-10T00:00:00.000Z`);
  },
);

// fails if: an invoice repeated, or an older one arriving late, moves the plan back; or its period, over, grants
it("a repeated or older paid invoice changes nothing, and grants only while its period lasts", () => {
  const renewed = { ...starterJan, cycleStartedAt: FEB10, cycleEndsAt: MAR10 };
  expect(
    decide(renewed, { kind: "cycle_paid", plan: "starter", periodStart: JAN10, periodEnd: FEB10, at: FEB12 }),
  ).toEqual({ next: null, tooEarly: false, grant: null });
  expect(
    decide(renewed, { kind: "cycle_paid", plan: "starter", periodStart: FEB10, periodEnd: MAR10, at: FEB12 }).grant
      ?.idempotencyKey,
  ).toBe("plan_cycle:starter:2027-02-10T00:00:00.000Z");
});

// fails if: an upgrade does not take effect at once in the same cycle, or its grant is not the difference between the
// plans' credits for the part of the cycle left (rounded down to the millicredit)
it("an upgrade paid mid-cycle moves the plan now and grants the difference for what is left of the cycle", () => {
  // Jan 25 12:00 to Feb 10 is 15.5 of the cycle's 31 days: half the cycle.
  expect(decide(starterJan, { kind: "plan_change_paid", ...upgrade, at: JAN25 })).toEqual({
    next: { ...iso(starterJan), plan: "growth", planChangedAt: "2027-01-25T12:00:00.000Z" },
    tooEarly: false,
    grant: {
      plan: "growth",
      kind: "plan_monthly",
      idempotencyKey: "plan_upgrade:in_up",
      millicredits: 15_000_000,
      expiresAt: "2027-02-10T00:00:00.000Z",
    },
  });
});

// fails if: a proration told again after its plan change was written, but before its grant was (a ledger failure
// after the commit), grants nothing; or an older change told after a newer one moves the plan back (review of #1335)
it.each<{ name: string; state: PlanState }>([
  {
    name: "after the plan moved",
    state: { ...starterJan, plan: "growth", planChangedAt: JAN25 },
  },
  {
    name: "after a newer change to Scale",
    state: { ...starterJan, plan: "scale", planChangedAt: new Date("2027-01-28T00:00:00.000Z") },
  },
])("a proration told $name keeps the plan and still asks for its own grant", ({ state }) => {
  expect(decide(state, { kind: "plan_change_paid", ...upgrade, at: JAN26 })).toEqual({
    next: null,
    tooEarly: false,
    grant: {
      plan: "growth",
      kind: "plan_monthly",
      idempotencyKey: "plan_upgrade:in_up",
      millicredits: 15_000_000,
      expiresAt: "2027-02-10T00:00:00.000Z",
    },
  });
});

// fails if: a proration that credited no plan of ours is taken for a change from nothing, granting the whole difference
it("a proration that credited none of our plans changes the plan but grants nothing", () => {
  expect(decide(starterJan, { kind: "plan_change_paid", ...upgrade, fromPlan: null, at: JAN25 }).grant).toBe(null);
});

// fails if: a plan change of a cycle the workspace has not reached is applied to the old cycle, or one of a cycle
// already gone moves the plan
it.each<{ name: string; changedAt: Date; tooEarly: boolean }>([
  { name: "of a cycle not opened yet waits", changedAt: FEB12, tooEarly: true },
  { name: "of a cycle already gone is stale", changedAt: new Date("2027-01-05T00:00:00.000Z"), tooEarly: false },
])("a plan change $name", ({ changedAt, tooEarly }) => {
  expect(decide(starterJan, { kind: "plan_change_paid", ...upgrade, changedAt, at: FEB12 })).toEqual({
    next: null,
    tooEarly,
    grant: null,
  });
  expect(decide(null, { kind: "plan_change_paid", ...upgrade, changedAt, at: FEB12 }).tooEarly).toBe(true);
});

// fails if: a plan change to the plan the workspace is already on grants again
it("a plan change to the current plan changes and grants nothing", () => {
  expect(
    decide(starterJan, {
      kind: "plan_change_paid",
      plan: "starter",
      fromPlan: "starter",
      changedAt: JAN25,
      invoiceId: "in_same",
      at: JAN25,
    }),
  ).toEqual({
    next: null,
    tooEarly: false,
    grant: null,
  });
});

// fails if: a failed renewal does not put the plan past due, repeated failures restart the grace, or a failure of an
// invoice older than the cycle counts
it("a failed payment puts the plan past due once, from the first failure", () => {
  expect(decide(starterJan, { kind: "payment_failed", periodStart: FEB10, at: FEB10 })).toEqual({
    next: { ...iso(starterJan), status: "past_due", pastDueSince: "2027-02-10T00:00:00.000Z" },
    tooEarly: false,
    grant: null,
  });
  expect(decide(pastDue, { kind: "payment_failed", periodStart: FEB10, at: FEB12 }).next).toBe(null);
  const renewed = { ...starterJan, cycleStartedAt: FEB10, cycleEndsAt: MAR10 };
  expect(decide(renewed, { kind: "payment_failed", periodStart: JAN10, at: FEB12 }).next).toBe(null);
  expect(decide(null, { kind: "payment_failed", periodStart: FEB10, at: FEB12 }).next).toBe(null);
});

// fails if: a plan past due is held before the grace ends, or not held once it has
it.each<{ at: Date; status: string | null }>([
  { at: new Date(FEB17.getTime() - 1), status: null },
  { at: FEB17, status: "held" },
])("past due since Feb 10 with 7 days of grace, at $at", ({ at, status }) => {
  expect(decide(pastDue, { kind: "grace_over", graceMs: 7 * DAY_MS, at }).next?.status ?? null).toBe(status);
});

// fails if: the grace sweep holds a plan that is not past due
it.each<PlanState["status"]>(["active", "trial", "held", "canceled"])("the grace sweep leaves a %s plan", (status) => {
  expect(decide({ ...starterJan, status }, { kind: "grace_over", graceMs: 0, at: MAR10 }).next).toBe(null);
});

// fails if: a payment that comes in after a failure, or after the hold, does not bring the plan back to active
it.each<PlanState["status"]>(["past_due", "held"])("a paid renewal brings a %s plan back to active", (status) => {
  expect(
    decide(
      { ...pastDue, status },
      { kind: "cycle_paid", plan: "starter", periodStart: FEB10, periodEnd: MAR10, at: FEB12 },
    ).next,
  ).toEqual({
    plan: "starter",
    status: "active",
    cycleStartedAt: "2027-02-10T00:00:00.000Z",
    cycleEndsAt: "2027-03-10T00:00:00.000Z",
    pastDueSince: null,
    planChangedAt: null,
  });
});

// fails if: the end of the subscription does not cancel the plan, or the late end of an older subscription cancels the
// plan a newer one started
it("the end of the subscription cancels the plan, but not when it ended before the current cycle", () => {
  expect(decide(starterJan, { kind: "subscription_ended", endedAt: FEB10, at: FEB10 }).next).toEqual({
    ...iso(starterJan),
    status: "canceled",
  });
  expect(decide(starterJan, { kind: "subscription_ended", endedAt: JAN10, at: FEB10 }).next).toBe(null);
  const canceled = { ...starterJan, status: "canceled" as const };
  expect(decide(canceled, { kind: "subscription_ended", endedAt: FEB10, at: FEB10 }).next).toBe(null);
  expect(
    decide(canceled, { kind: "cycle_paid", plan: "starter", periodStart: JAN10, periodEnd: FEB10, at: JAN25 }).next,
  ).toBe(null);
});

// fails if: the operator's plan does not start a cycle now, the same plan within the cycle restarts it, or the
// operator setting the plan again does not lift a hold (ADR-0149)
it("the operator starts a cycle on a new plan, keeps it on the same one, and lifts a hold", () => {
  expect(decide(null, { kind: "operator_set", plan: "trial", at: JAN10 })).toEqual({
    next: {
      plan: "trial",
      status: "trial",
      cycleStartedAt: "2027-01-10T00:00:00.000Z",
      cycleEndsAt: "2027-02-09T00:00:00.000Z",
      pastDueSince: null,
      planChangedAt: null,
    },
    tooEarly: false,
    grant: {
      plan: "trial",
      kind: "promotional",
      idempotencyKey: "trial_promotional",
      millicredits: 2_000_000,
      expiresAt: "2027-02-09T00:00:00.000Z",
    },
  });
  const same = decide(starterJan, { kind: "operator_set", plan: "starter", at: JAN25 });
  expect([same.next, same.grant?.idempotencyKey]).toEqual([null, "plan_cycle:starter:2027-01-10T00:00:00.000Z"]);
  expect(decide({ ...pastDue, status: "held" }, { kind: "operator_set", plan: "starter", at: JAN25 }).next).toEqual(
    iso(starterJan),
  );
  expect(decide(null, { kind: "operator_set", plan: "internal", at: JAN10 }).grant).toBe(null);
});

// fails if: the operator setting the plan a paid change moved the cycle to grants that plan's whole cycle on top of
// the base and the proration (review of #1335)
it("the operator setting the plan a paid change moved to within the cycle grants nothing more", () => {
  const upgraded = { ...starterJan, plan: "growth" as const, planChangedAt: JAN25 };
  expect(decide(upgraded, { kind: "operator_set", plan: "growth", at: JAN26 })).toEqual({
    next: null,
    tooEarly: false,
    grant: null,
  });
});

// fails if: a new workspace does not start on the Trial with its promotional credits for 30 days, under the one key a
// workspace's trial grant has (issue #1352, ADR-0157)
it("a trial started on a workspace without a plan puts it on the Trial with its promotional credits", () => {
  expect(decide(null, { kind: "trial_started", at: JAN10 })).toEqual({
    next: {
      plan: "trial",
      status: "trial",
      cycleStartedAt: "2027-01-10T00:00:00.000Z",
      cycleEndsAt: "2027-02-09T00:00:00.000Z",
      pastDueSince: null,
      planChangedAt: null,
    },
    tooEarly: false,
    grant: {
      plan: "trial",
      kind: "promotional",
      idempotencyKey: "trial_promotional",
      millicredits: 2_000_000,
      expiresAt: "2027-02-09T00:00:00.000Z",
    },
  });
});

// fails if: starting a trial moves a workspace that already has a plan, or grants it the trial's credits (issue #1352)
it.each<PlanState>([starterJan, pastDue, { ...starterJan, plan: "trial", status: "trial" }])(
  "a trial started on a workspace with a plan changes and grants nothing",
  (state) => {
    expect(decide(state, { kind: "trial_started", at: JAN26 })).toEqual({ next: null, tooEarly: false, grant: null });
  },
);

// fails if: the operator setting the Trial again in a later cycle grants a workspace a second trial (issue #1352)
it("the operator's Trial grants under the workspace's one trial key, whatever the cycle", () => {
  expect(decide(null, { kind: "operator_set", plan: "trial", at: MAR10 }).grant?.idempotencyKey).toBe(
    "trial_promotional",
  );
});
