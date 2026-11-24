import { receivePaymentEvent, setAutoTopUp, startPlanCheckout, topUpLowBalances } from "@agora/domain";
import { FakePaymentProvider, makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { runTopUpCommand, USAGE } from "./top-up-command.ts";

// ADR-0161: the operator reads a workspace's automatic top-up and settles its abandoned charge by the provider's
// invoice.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const NOW = new Date("2027-01-10T09:00:00.000Z");
const DAY = 24 * 60 * 60_000;

// fails if: the operator cannot see the charge holding a workspace's automatic top-up, or settling it by its paid
// invoice does not grant its pack and release the automatic top-up
it("the operator reads the abandoned charge and settles it by its paid invoice", async () => {
  const payments = new FakePaymentProvider();
  let now = NOW;
  const deps = makeTestDeps({ clock: { now: () => now }, payments });
  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");
  await startPlanCheckout(deps, owner.auth, { plan: "starter", successUrl: "http://w/ok", cancelUrl: "http://w/no" });
  const customerId = payments.checkouts[0]?.customerId ?? "";
  payments.invoices.set("in_cycle", {
    invoiceId: "in_cycle",
    customerId,
    paid: true,
    reason: "cycle",
    plan: "starter",
    fromPlan: null,
    periodStart: new Date("2027-01-10T08:00:00.000Z"),
    periodEnd: new Date("2027-02-10T08:00:00.000Z"),
  });
  await receivePaymentEvent(deps, { kind: "invoice_paid", eventId: "evt_cycle", invoiceId: "in_cycle" });
  await setAutoTopUp(deps, owner.auth, { thresholdCredits: 1_000_000, packCredits: 2_500, monthlyLimitCredits: 2_500 });
  payments.card = "paid_unanswered";
  await topUpLowBalances({ ...deps, payments });
  now = new Date(NOW.getTime() + DAY);
  await topUpLowBalances({ ...deps, payments });
  const workspace = `workspace_${owner.auth.workspaceId}`;

  const shown = await runTopUpCommand(deps, ["show", workspace]);
  const settled = await runTopUpCommand(deps, ["settle", workspace, "--by", "gabriel"]);
  const again = await runTopUpCommand(deps, ["settle", workspace, "--by", "gabriel"]);

  expect(shown).toEqual({
    ok: true,
    output: [
      "below 1000000 credits, a pack of 2500, up to 2500 a month",
      "open charge 2027-01:1 (abandoned): 2500 credits, 1 tries, made 2027-01-10 09:00, last tried 2027-01-10 09:00",
      "paid this month: 0 credits",
    ].join("\n"),
  });
  expect(settled).toEqual({
    ok: true,
    output: "charge 2027-01:1 was paid: its credits are granted; the automatic top-up resumes",
  });
  expect(again).toEqual({ ok: false, output: `${workspace} has no abandoned charge` });
  expect((await runTopUpCommand(deps, ["show", workspace])).output).toContain("paid this month: 2500 credits");
});

// fails if: the command runs on a malformed workspace, without the operator's handle, with an email as the handle, or
// without a payment provider
it("refuses a malformed command, a handle that is not one, and a server without a payment provider", async () => {
  const deps = makeTestDeps({ clock: { now: () => NOW } });
  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");
  const workspace = `workspace_${owner.auth.workspaceId}`;

  expect(await runTopUpCommand(deps, ["show", "acme"])).toEqual({ ok: false, output: USAGE });
  expect(await runTopUpCommand(deps, ["settle", workspace])).toEqual({ ok: false, output: USAGE });
  expect(await runTopUpCommand(deps, ["settle", workspace, "--by", "ada@acme.test"])).toEqual({
    ok: false,
    output: USAGE,
  });
  expect(await runTopUpCommand(deps, ["settle", workspace, "--by", "gabriel"])).toEqual({
    ok: false,
    output: "the payment provider is not configured",
  });
  expect(await runTopUpCommand(deps, ["show", workspace])).toEqual({
    ok: true,
    output: "no automatic top-up\nno open charge\npaid this month: 0 credits",
  });
});
