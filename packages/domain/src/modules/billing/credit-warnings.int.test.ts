import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { grantCredits } from "./credit-ledger.ts";
import { findCreditWarning, sendCreditWarnings } from "./credit-warnings.ts";
import { startTrialIn } from "./trial.ts";
import { debitUsage } from "./usage-debits.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

// #1351 (ADR-0160): a warning at 50, 80 and 100% of the cycle's pool, once per share and cycle.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const NOW = new Date("2027-01-10T09:00:00.000Z");
const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };
const HOUR = 60 * 60_000;
const byOperator = { actor: "operator:test" };

/** A clock the test moves, and the deps with the switch on. */
function setUp(billing: typeof ON | null = ON) {
  const clock = { at: NOW, now: () => clock.at };
  const deps = makeTestDeps({ clock, ...(billing && { billing }) });
  return { deps, clock };
}

let spent = 0;
/** Spends `millicredits` of the workspace, as a call to the model outside a Run does (at a multiplier of 1). */
async function spend(deps: TestDeps, auth: AuthContext, millicredits: number) {
  spent += 1;
  await debitUsage(deps, auth, {
    usageKey: `test:spend:${spent}`,
    runId: null,
    multiplier: 1,
    usage: { known: true, costMicroUsd: millicredits * 10, billingPath: "api" },
    log: { call: spent },
  });
}

/** The Starter plan: a pool of 10,000 credits (10,000,000 millicredits) this cycle. */
async function onStarter(deps: TestDeps, account = ada) {
  const owner = await ownerOfNewWorkspace(deps, account, account === ada ? "Acme" : "Globex");
  await setWorkspacePlan(deps, owner.auth, { plan: "starter", ...byOperator });
  return owner.auth;
}

const subjects = (deps: TestDeps) => deps.mailer.sent.map((email) => [email.to, email.subject]);

// fails if: a share is not warned of, is warned of twice in the cycle, or a debit below 50% warns
it("each share of the pool is emailed once in the cycle, as the use crosses it", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);

  await spend(deps, owner, 4_999_999);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  expect(subjects(deps)).toEqual([]);

  await spend(deps, owner, 1);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  await spend(deps, owner, 1_000_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  expect(subjects(deps)).toEqual([["ada@acme.test", "Acme has used 50% of this cycle's credits on Ágora"]]);

  await spend(deps, owner, 2_000_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  await spend(deps, owner, 2_000_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  expect(subjects(deps)).toEqual([
    ["ada@acme.test", "Acme has used 50% of this cycle's credits on Ágora"],
    ["ada@acme.test", "Acme has used 80% of this cycle's credits on Ágora"],
    ["ada@acme.test", "Acme has used all of this cycle's credits on Ágora"],
  ]);
  expect(deps.mailer.sent.at(-1)?.text).toBe(
    [
      "Acme has used all of the credits of this cycle (10,000 of 10,000 credits).",
      "When no credits are left, agents don't start new requests.",
      "This cycle ends on February 10, 2027.",
      "",
      "An Owner sees the plan and the credits in Manage → Billing.",
    ].join("\n"),
  );
});

// fails if: a jump past two shares emails both, or the share skipped is emailed later
it("a use that jumps past two shares emails only the highest, and the lower one never after", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);

  await spend(deps, owner, 8_500_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  await spend(deps, owner, 100_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });

  expect(subjects(deps)).toEqual([["ada@acme.test", "Acme has used 80% of this cycle's credits on Ágora"]]);
});

// fails if: the email skips a Manager, reaches a member, or reaches someone of another workspace
it("the Owners and the Managers are emailed, never a member nor another workspace", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  await personIn(deps, owner.workspaceId, bea, "manager");
  await personIn(deps, owner.workspaceId, cid, "member");
  const other = await onStarter(deps, linus);

  await spend(deps, owner, 5_000_000);
  await spend(deps, other, 1_000_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });

  expect(subjects(deps)).toEqual([
    ["ada@acme.test", "Acme has used 50% of this cycle's credits on Ágora"],
    ["bea@acme.test", "Acme has used 50% of this cycle's credits on Ágora"],
  ]);
});

// fails if: the shares of the cycle before keep the new cycle from warning
it("a new cycle warns again", async () => {
  const { deps, clock } = setUp();
  const owner = await onStarter(deps);
  await spend(deps, owner, 5_000_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });

  clock.at = new Date("2027-02-11T09:00:00.000Z");
  await setWorkspacePlan(deps, owner, { plan: "starter", ...byOperator });
  await spend(deps, owner, 6_000_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });

  expect(subjects(deps)).toEqual([
    ["ada@acme.test", "Acme has used 50% of this cycle's credits on Ágora"],
    ["ada@acme.test", "Acme has used 50% of this cycle's credits on Ágora"],
  ]);
});

// fails if: two sweeps at the same time both email the same share
it("two sweeps at the same time email a share once", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  await spend(deps, owner, 5_000_000);

  await Promise.all([
    sendCreditWarnings(deps, { movedWithinMs: HOUR }),
    sendCreditWarnings(deps, { movedWithinMs: HOUR }),
    sendCreditWarnings(deps, { movedWithinMs: HOUR }),
  ]);

  expect(subjects(deps)).toEqual([["ada@acme.test", "Acme has used 50% of this cycle's credits on Ágora"]]);
});

// fails if: a use in shadow, on the internal plan, or outside the pool (a top-up) warns, or a balance that moved before
// the window is read
it("shadow, the internal plan, a top-up and a balance that did not move in the window warn of nothing", async () => {
  const shadow = setUp(null);
  const inShadow = await onStarter(shadow.deps);
  await spend(shadow.deps, inShadow, 9_000_000);
  await sendCreditWarnings(shadow.deps, { movedWithinMs: HOUR });
  expect(subjects(shadow.deps)).toEqual([]);

  const { deps, clock } = setUp();
  const internal = (await ownerOfNewWorkspace(deps, bea)).auth;
  await grantCredits(deps, internal, {
    kind: "top_up",
    amountMillicredits: 1_000_000,
    expiresAt: null,
    source: "operator",
    idempotencyKey: "top-up-1",
    ...byOperator,
  });
  await spend(deps, internal, 900_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  expect(subjects(deps)).toEqual([]);

  const late = await onStarter(deps, linus);
  await spend(deps, late, 5_000_000);
  clock.at = new Date(NOW.getTime() + 2 * HOUR);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });
  expect(subjects(deps)).toEqual([]);
});

// fails if: the Trial's promotional grant is left out of the pool, so the Trial is never warned of
it("the Trial's credits are a pool: a workspace on the Trial is warned of", async () => {
  const { deps } = setUp();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  await deps.db.transaction((tx) => startTrialIn(tx, deps, owner));

  await spend(deps, owner, 1_600_000);
  await sendCreditWarnings(deps, { movedWithinMs: HOUR });

  expect(subjects(deps)).toEqual([["ada@acme.test", "Acme has used 80% of this cycle's credits on Ágora"]]);
  expect(await findCreditWarning(deps, owner)).toEqual({ ok: true, value: { threshold: 80 } });
});

// fails if: the band's share is not the one reached now, a member sees it, or one workspace reads another's
it("the band reads the share reached now, for an Owner and a Manager of the workspace only", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  const manager = (await personIn(deps, owner.workspaceId, bea, "manager")).auth;
  const member = (await personIn(deps, owner.workspaceId, cid, "member")).auth;
  const other = await onStarter(deps, linus);

  expect(await findCreditWarning(deps, owner)).toEqual({ ok: true, value: { threshold: null } });
  await spend(deps, owner, 10_000_000);

  expect(await findCreditWarning(deps, owner)).toEqual({ ok: true, value: { threshold: 100 } });
  expect(await findCreditWarning(deps, manager)).toEqual({ ok: true, value: { threshold: 100 } });
  expect(await findCreditWarning(deps, member)).toEqual({ ok: false, error: { code: "not_found" } });
  expect(await findCreditWarning(deps, other)).toEqual({ ok: true, value: { threshold: null } });
});
