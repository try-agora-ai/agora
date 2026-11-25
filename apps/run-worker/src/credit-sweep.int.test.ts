import { findCreditBalance, findWorkspacePlan } from "@agora/domain";
import { FakePaymentProvider, makeTestDeps, ownerOfNewWorkspace, pastDuePlanWithCredits } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createCreditSweep } from "./credit-sweep.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_MS = 7 * DAY_MS;
const START = new Date("2027-01-10T12:00:00Z");

function setup() {
  let now = START;
  const deps = makeTestDeps({ clock: { now: () => now }, payments: new FakePaymentProvider() });
  return { deps, moveTo: (at: Date) => (now = at) };
}

const sweepLines = (deps: ReturnType<typeof makeTestDeps>) =>
  deps.logger.lines
    .filter((line) => line.msg === "credit sweep ran")
    .map(({ expiredWorkspaces, heldPlans, checkedBalances }) => ({ expiredWorkspaces, heldPlans, checkedBalances }));

// fails if: a second sweep right after the first (a worker started again within the hour) expires, holds or checks
// again, or changes the balance or the plan's history a second time (#1383)
it("two sweeps in a row expire, hold and check once, and another workspace is untouched", async () => {
  const { deps, moveTo } = setup();
  const acme = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" }, "Acme");
  const globex = await ownerOfNewWorkspace(
    deps,
    { subject: "linus", email: "linus@globex.test", name: "Linus" },
    "Globex",
  );
  await pastDuePlanWithCredits(deps, acme.auth);
  const globexBefore = await findWorkspacePlan(deps, globex.auth);

  moveTo(new Date(START.getTime() + 30 * DAY_MS));
  const sweep = createCreditSweep(deps, { graceMs: GRACE_MS });
  await sweep();
  await sweep();

  expect(sweepLines(deps)).toEqual([
    { expiredWorkspaces: 1, heldPlans: 1, checkedBalances: 1 },
    { expiredWorkspaces: 0, heldPlans: 0, checkedBalances: null },
  ]);
  expect(await findCreditBalance(deps, acme.auth)).toMatchObject({ availableMillicredits: 0, reservedMillicredits: 0 });
  const plan = await findWorkspacePlan(deps, acme.auth);
  expect(plan?.status).toBe("held");
  expect(plan?.changes.map((change) => change.changedBy)).toEqual(["provider:stripe", "provider:stripe", "system"]);
  expect(await findWorkspacePlan(deps, globex.auth)).toEqual(globexBefore);
  expect(deps.logger.lines.filter((line) => line.msg === "credit balance diverged")).toEqual([]);
});

// fails if: the daily check of the balances is skipped on a new UTC day by a sweep that already checked the day before
it("checks the balances again at the first sweep of the next UTC day", async () => {
  const { deps, moveTo } = setup();
  const acme = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" }, "Acme");
  await pastDuePlanWithCredits(deps, acme.auth);
  const sweep = createCreditSweep(deps, { graceMs: GRACE_MS });
  await sweep();
  await sweep();
  moveTo(new Date(START.getTime() + DAY_MS));
  await sweep();

  expect(sweepLines(deps).map((line) => line.checkedBalances)).toEqual([1, null, 1]);
});
