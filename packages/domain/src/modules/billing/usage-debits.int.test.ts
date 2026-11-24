import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { queueRuns } from "../runs/index.ts";
import { checkCreditBalances, findCreditBalance } from "./credit-balance.ts";
import { grantCredits } from "./credit-ledger.ts";
import { debitRunCall, listRunUsageDebits, runCreditsOf, settleRunCredits } from "./usage-debits.ts";
import { listRunUsageEvents, type RunCallUsage, recordRunCallUsage } from "./usage-events.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };

/** A Run of a new workspace, and one call of it: US$ 0.0061 at a multiplier of 3, 1,830 millicredits. */
async function runOf(
  deps: TestDeps,
  account = ada,
): Promise<{ owner: AuthContext; call: RunCallUsage & { usage: { known: true } } }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, account);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return {
    owner,
    call: {
      runId: run.runId,
      agentId,
      roomId,
      requestedBy: owner.userId,
      model: "test-small",
      attempt: "wf-1:act-1:1",
      call: 1,
      multiplier: 3,
      usage: {
        known: true,
        inputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 500,
        reasoningTokens: 0,
        costMicroUsd: 6100,
        priceVersion: "2026-11-24",
        billingPath: "api",
      },
    },
  };
}

const available = async (deps: TestDeps, owner: AuthContext) =>
  (await findCreditBalance(deps, owner))?.availableMillicredits;

// fails if: with the switch off, a use moves the ledger, or its shadow debit is not written with its credits
it("with the switch off, each use is a shadow debit whose credits add up to its usage events", async () => {
  const deps = makeTestDeps();
  const { owner, call } = await runOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
  const second = { ...call, call: 2, usage: { ...call.usage, costMicroUsd: 1 } };

  for (const each of [call, second]) {
    await recordRunCallUsage(deps, owner, each);
    await debitRunCall(deps, owner, each);
  }

  expect(await listRunUsageEvents(deps, owner, { runId: call.runId })).toHaveLength(2);
  expect(await listRunUsageDebits(deps, owner, { runId: call.runId })).toEqual([
    {
      kind: "debit",
      usageKey: `run_${call.runId}:attempt:wf-1:act-1:1:call:1`,
      runId: call.runId,
      amountMillicredits: 1830,
      applied: false,
      reason: "enforcement_off",
    },
    {
      kind: "debit",
      usageKey: `run_${call.runId}:attempt:wf-1:act-1:1:call:2`,
      runId: call.runId,
      amountMillicredits: 1,
      applied: false,
      reason: "enforcement_off",
    },
  ]);
  expect(await available(deps, owner)).toBe(10_000_000);
});

// fails if: a workspace on the internal plan is billed, or a use by the subscription costs credits
it("with the switch on, the internal plan stays in shadow and a call by the subscription costs nothing", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, call } = await runOf(deps);

  await debitRunCall(deps, owner, call);
  await debitRunCall(deps, owner, { ...call, call: 2, usage: { ...call.usage, billingPath: "subscription" } });
  await debitRunCall(deps, owner, { ...call, call: 3, usage: { known: false, sentInputTokens: 900 } });

  expect(
    (await listRunUsageDebits(deps, owner, { runId: call.runId })).map((d) => [d.amountMillicredits, d.reason]),
  ).toEqual([
    [1830, "internal_plan"],
    [0, "subscription"],
    [0, "unknown_usage"],
  ]);
  expect(await runCreditsOf(deps, owner, { runId: call.runId })).toBeNull();
});

// fails if: the same call debited twice takes the credits twice, or a debit is not applied to the ledger
it("with the switch on and a plan, a call is debited once from the balance, however often it is written", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, call } = await runOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });

  const results = await Promise.all(Array.from({ length: 4 }, () => debitRunCall(deps, owner, call)));

  expect(results.map((r) => r.available)).toEqual([9_998_170, 9_998_170, 9_998_170, 9_998_170]);
  expect(await available(deps, owner)).toBe(9_998_170);
  expect(await listRunUsageDebits(deps, owner, { runId: call.runId })).toMatchObject([
    { kind: "debit", amountMillicredits: 1830, applied: true, reason: null },
  ]);
});

// fails if: the last call is refused or lost when the balance cannot cover it, or the projection diverges from the
// ledger once it goes below zero
it("the last call takes the balance below zero by what it cost, and the ledger agrees with its projection", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, call } = await runOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 1_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "small",
  });

  expect(await debitRunCall(deps, owner, call)).toEqual({ available: -830 });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: a Run that failed because of the provider keeps its debits, or a second settle refunds them again
it("a Run refunded at its end gets every debit back once, and its reservation is released", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, call } = await runOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
  await debitRunCall(deps, owner, call);
  await debitRunCall(deps, owner, { ...call, call: 2 });

  await settleRunCredits(deps, owner, { runId: call.runId, refund: true });
  await settleRunCredits(deps, owner, { runId: call.runId, refund: true });

  expect(await available(deps, owner)).toBe(10_000_000);
  expect(
    (await listRunUsageDebits(deps, owner, { runId: call.runId })).map((d) => [d.kind, d.amountMillicredits]),
  ).toEqual([
    ["debit", 1830],
    ["debit", 1830],
    ["refund", 1830],
    ["refund", 1830],
  ]);
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: a debit of one workspace changes another's balance, or its debits are read from the other
it("a debit of one workspace leaves another's balance and debits untouched", async () => {
  const deps = makeTestDeps({ billing: ON });
  const acme = await runOf(deps, ada);
  const globex = await runOf(deps, linus);
  for (const { owner } of [acme, globex])
    await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });

  await debitRunCall(deps, acme.owner, acme.call);

  expect(await available(deps, globex.owner)).toBe(10_000_000);
  expect(await listRunUsageDebits(deps, globex.owner, { runId: acme.call.runId })).toEqual([]);
});

// fails if: a call written again after the switch changed moves the ledger while its stored debit says shadow, so its
// refund misses what was taken (review of #1332, round 1)
it("a call debited in shadow and written again after the switch is turned on keeps its first decision", async () => {
  const off = makeTestDeps();
  const { owner, call } = await runOf(off);
  await setWorkspacePlan(off, owner, { plan: "starter", actor: "operator:test" });
  await debitRunCall(off, owner, call);
  const on = makeTestDeps({ billing: ON });

  expect(await debitRunCall(on, owner, call)).toEqual({ available: null });
  await settleRunCredits(on, owner, { runId: call.runId, refund: true });

  expect(await available(on, owner)).toBe(10_000_000);
  expect(
    (await listRunUsageDebits(on, owner, { runId: call.runId })).map((d) => [d.kind, d.applied, d.reason]),
  ).toEqual([
    ["debit", false, "enforcement_off"],
    ["refund", false, "enforcement_off"],
  ]);
});

// fails if: a debit row says applied while its ledger movement failed, in separate transactions (review of #1332,
// round 2)
it("a debit the ledger refuses leaves no debit row: the row and its entries commit together", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, call } = await runOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
  // Past the ledger's largest movement (10^12 millicredits): refused as an invalid amount.
  const huge = { ...call, usage: { ...call.usage, costMicroUsd: 4_000_000_000_000 } };

  await expect(debitRunCall(deps, owner, huge)).rejects.toThrow("invalid_amount");

  expect(await listRunUsageDebits(deps, owner, { runId: call.runId })).toEqual([]);
  expect(await available(deps, owner)).toBe(10_000_000);
});

// fails if: a workspace with a plan and no grant at all records a debit as applied that moved nothing
it("a call of a workspace with a plan and no grant is recorded unapplied, with no_grant", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, call } = await runOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });

  expect(await debitRunCall(deps, owner, call)).toEqual({ available: null });

  expect(await listRunUsageDebits(deps, owner, { runId: call.runId })).toMatchObject([
    { kind: "debit", amountMillicredits: 1830, applied: false, reason: "no_grant" },
  ]);
});
