import { expect, it } from "vitest";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { checkCreditBalances, expireDueCredits, findCreditBalance } from "./credit-balance.ts";
import {
  adjustCredits,
  debitCredits,
  expireCredits,
  type GrantInput,
  grantCredits,
  refundCredits,
  releaseCredits,
  reserveCredits,
} from "./credit-ledger.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

type TestDeps = ReturnType<typeof makeTestDeps>;

const DAY = 24 * 60 * 60 * 1000;
const START = new Date("2026-12-01T00:00:00Z");
const day = (n: number) => new Date(START.getTime() + n * DAY);

/** Test deps whose clock the test moves. */
function movableDeps() {
  let now = START;
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, moveTo: (at: Date) => (now = at) };
}

async function workspace(deps: TestDeps, person = ada, name = "Acme"): Promise<WorkspaceScope> {
  return { workspaceId: (await ownerOfNewWorkspace(deps, person, name)).auth.workspaceId };
}

const grant = (overrides: Partial<GrantInput> & Pick<GrantInput, "idempotencyKey">): GrantInput => ({
  kind: "plan_monthly",
  amountMillicredits: 1_000_000,
  expiresAt: day(30),
  source: "operator",
  actor: "operator:gabriel",
  ...overrides,
});

async function balanceOf(deps: TestDeps, scope: WorkspaceScope) {
  const balance = await findCreditBalance(deps, scope);
  if (!balance) throw new Error("the test's workspace exists");
  return balance;
}

const remainingByKind = async (deps: TestDeps, scope: WorkspaceScope) =>
  (await balanceOf(deps, scope)).grants.map((g) => [g.kind, g.remainingMillicredits]);

// fails if: credits are not spent from the grant that expires first, or promotional is not spent before paid when
// both expire together (ADR-0146)
it("spends the grant that expires first, then promotional before the plan when they expire together", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(
    deps,
    acme,
    grant({ idempotencyKey: "plan", kind: "plan_monthly", amountMillicredits: 1_000_000 }),
  );
  await grantCredits(deps, acme, grant({ idempotencyKey: "promo", kind: "promotional", amountMillicredits: 500_000 }));
  await grantCredits(
    deps,
    acme,
    grant({ idempotencyKey: "pack", kind: "top_up", amountMillicredits: 300_000, expiresAt: day(10) }),
  );

  expect(
    await debitCredits(deps, acme, { idempotencyKey: "use-1", amountMillicredits: 1_000_000, actor: "system" }),
  ).toEqual({
    ok: true,
    value: { amountMillicredits: 1_000_000, entries: { debit: 3 } },
  });

  expect(await remainingByKind(deps, acme)).toEqual([
    ["top_up", 0],
    ["promotional", 0],
    ["plan_monthly", 800_000],
  ]);
  expect(await balanceOf(deps, acme)).toMatchObject({
    availableMillicredits: 800_000,
    reservedMillicredits: 0,
  });
});

// fails if: the same debit sent twice debits twice (ADR-0146)
it("a debit sent twice with the same key debits once", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 10_000 }));
  const debit = { idempotencyKey: "run_1:attempt:1:call:1", amountMillicredits: 1_500, actor: "system" };

  const results = await Promise.all([debitCredits(deps, acme, debit), debitCredits(deps, acme, debit)]);
  expect(await debitCredits(deps, acme, debit)).toEqual({
    ok: true,
    value: { amountMillicredits: 1_500, entries: {} },
  });

  // Whichever came first wrote the entry; the other found it.
  expect(results).toHaveLength(2);
  expect(results).toEqual(
    expect.arrayContaining([
      { ok: true, value: { amountMillicredits: 1_500, entries: { debit: 1 } } },
      { ok: true, value: { amountMillicredits: 1_500, entries: {} } },
    ]),
  );
  expect((await balanceOf(deps, acme)).availableMillicredits).toBe(8_500);
  expect(await debitCredits(deps, acme, { ...debit, amountMillicredits: 2_000 })).toEqual({
    ok: false,
    error: { code: "idempotency_key_reused" },
  });
});

// fails if: two debits at once both pass a balance that covers one, and the balance goes below zero (ADR-0146)
it("simultaneous debits never take the balance below zero", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));

  const two = await Promise.all(
    ["a", "b"].map((key) =>
      debitCredits(deps, acme, { idempotencyKey: key, amountMillicredits: 1_000, actor: "system" }),
    ),
  );
  expect(two.filter((r) => r.ok)).toHaveLength(1);
  expect(two.filter((r) => !r.ok)).toEqual([
    { ok: false, error: { code: "insufficient_credits", availableMillicredits: 0 } },
  ]);

  await grantCredits(deps, acme, grant({ idempotencyKey: "more", amountMillicredits: 550 }));
  const ten = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      reserveCredits(deps, acme, { idempotencyKey: `r${i}`, amountMillicredits: 100, actor: "system" }),
    ),
  );
  expect(ten.filter((r) => r.ok)).toHaveLength(5);
  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 50, reservedMillicredits: 500 });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: a grant past its expiry keeps its credits, or the expiry is not written in the ledger (ADR-0146)
it("expiry writes the entry and takes what was left of the grant", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000, expiresAt: day(30) }));
  await grantCredits(
    deps,
    acme,
    grant({ idempotencyKey: "pack", kind: "top_up", amountMillicredits: 400, expiresAt: null }),
  );
  await debitCredits(deps, acme, { idempotencyKey: "use", amountMillicredits: 300, actor: "system" });

  moveTo(day(29));
  expect(await expireDueCredits(deps)).toEqual({ workspaces: 0, entries: {} });
  moveTo(day(30));
  expect(await expireDueCredits(deps)).toEqual({ workspaces: 1, entries: { expire: 1 } });
  expect(await expireCredits(deps, acme)).toEqual({ ok: true, value: { expiredMillicredits: 0, entries: {} } });

  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 400 });
  expect(await remainingByKind(deps, acme)).toEqual([
    ["plan_monthly", 0],
    ["top_up", 400],
  ]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "credit entries recorded",
      workspaceId: acme.workspaceId,
      kind: "expire",
      entries: 1,
      amountMillicredits: -700,
    }),
  );
});

// fails if: a debit spends a grant already past its expiry because the sweep has not run yet (ADR-0146)
it("a grant past its expiry is not spent before the sweep runs", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000, expiresAt: day(30) }));

  moveTo(day(31));
  expect(await debitCredits(deps, acme, { idempotencyKey: "late", amountMillicredits: 1, actor: "system" })).toEqual({
    ok: false,
    error: { code: "insufficient_credits", availableMillicredits: 0 },
  });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: credits released or refunded to a grant past its expiry become spendable again (ADR-0146)
it("credits given back to an expired grant expire with it", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000, expiresAt: day(30) }));
  await reserveCredits(deps, acme, { idempotencyKey: "hold", amountMillicredits: 600, actor: "system" });
  await debitCredits(deps, acme, { idempotencyKey: "use", amountMillicredits: 400, actor: "system" });

  moveTo(day(31));
  expect(await releaseCredits(deps, acme, { idempotencyKey: "hold", actor: "system" })).toEqual({
    ok: true,
    value: { amountMillicredits: 600, entries: { release: 1, expire: 1 } },
  });
  expect(await refundCredits(deps, acme, { idempotencyKey: "use", actor: "system" })).toEqual({
    ok: true,
    value: { amountMillicredits: 400, entries: { refund: 1, expire: 1 } },
  });

  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 0, reservedMillicredits: 0 });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: a release or a refund gives back twice, or gives back what was never taken (ADR-0146)
it("a reservation is released once and a debit refunded once", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));
  await reserveCredits(deps, acme, { idempotencyKey: "hold", amountMillicredits: 300, actor: "system" });
  await debitCredits(deps, acme, { idempotencyKey: "use", amountMillicredits: 200, actor: "system" });
  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 500, reservedMillicredits: 300 });

  for (let i = 0; i < 2; i++) {
    await releaseCredits(deps, acme, { idempotencyKey: "hold", actor: "system" });
    await refundCredits(deps, acme, { idempotencyKey: "use", actor: "system" });
  }

  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 1_000, reservedMillicredits: 0 });
  expect(await releaseCredits(deps, acme, { idempotencyKey: "use", actor: "system" })).toEqual({
    ok: false,
    error: { code: "reservation_not_found" },
  });
  expect(await refundCredits(deps, acme, { idempotencyKey: "hold", actor: "system" })).toEqual({
    ok: false,
    error: { code: "debit_not_found" },
  });
});

// fails if: the operator's adjustment is not written with who made it and why, or a negative one overdraws (ADR-0146)
it("the operator adjusts the balance up and down, never below zero", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  const by = { actor: "operator:gabriel", reason: "support ticket 42" };

  expect(await adjustCredits(deps, acme, { idempotencyKey: "a1", amountMillicredits: 2_000, ...by })).toMatchObject({
    ok: true,
    value: { amountMillicredits: 2_000 },
  });
  expect(await adjustCredits(deps, acme, { idempotencyKey: "a2", amountMillicredits: -500, ...by })).toEqual({
    ok: true,
    value: { amountMillicredits: -500, entries: { adjust: 1 } },
  });
  expect(await adjustCredits(deps, acme, { idempotencyKey: "a3", amountMillicredits: -5_000, ...by })).toEqual({
    ok: false,
    error: { code: "insufficient_credits", availableMillicredits: 1_500 },
  });

  const { rows } = await testWorker().db.$client.query(
    "select kind, amount_millicredits::int as amount, actor, reason from credit_entry where workspace_id = $1 order by amount_millicredits desc",
    [acme.workspaceId],
  );
  expect(rows).toEqual([
    { kind: "adjust", amount: 2_000, actor: "operator:gabriel", reason: "support ticket 42" },
    { kind: "adjust", amount: -500, actor: "operator:gabriel", reason: "support ticket 42" },
  ]);
  expect((await balanceOf(deps, acme)).grants).toMatchObject([
    { kind: "operator_adjustment", amountMillicredits: 2_000, remainingMillicredits: 1_500, expiresAt: null },
  ]);
});

// fails if: a zero, negative or fractional amount reaches the ledger (ADR-0146: whole millicredits)
it.each([0, -1, 1.5, Number.NaN])("an amount of %s is refused", async (amount) => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));

  expect(await grantCredits(deps, acme, grant({ idempotencyKey: "bad", amountMillicredits: amount }))).toEqual({
    ok: false,
    error: { code: "invalid_amount" },
  });
  expect(
    await debitCredits(deps, acme, { idempotencyKey: "bad", amountMillicredits: amount, actor: "system" }),
  ).toEqual({
    ok: false,
    error: { code: "invalid_amount" },
  });
  expect((await balanceOf(deps, acme)).availableMillicredits).toBe(1_000);
});

// fails if: a movement in one workspace changes another's balance or grants
it("two workspaces keep separate ledgers", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  const globex = await workspace(deps, linus, "Globex");
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));
  await grantCredits(deps, globex, grant({ idempotencyKey: "plan", amountMillicredits: 5_000 }));

  await debitCredits(deps, acme, { idempotencyKey: "use", amountMillicredits: 600, actor: "system" });
  expect(await debitCredits(deps, globex, { idempotencyKey: "use", amountMillicredits: 600, actor: "system" })).toEqual(
    {
      ok: true,
      value: { amountMillicredits: 600, entries: { debit: 1 } },
    },
  );
  expect(await releaseCredits(deps, globex, { idempotencyKey: "nothing-here", actor: "system" })).toEqual({
    ok: false,
    error: { code: "reservation_not_found" },
  });

  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 400 });
  expect(await balanceOf(deps, globex)).toMatchObject({ availableMillicredits: 4_400 });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 2, diverged: 0 });
});

// fails if: the ledger moves credits of a workspace that does not exist
it("a workspace that does not exist is refused", async () => {
  const { deps } = movableDeps();
  const missing = { workspaceId: "0199a000-0000-7000-8000-000000000000" };

  expect(await grantCredits(deps, missing, grant({ idempotencyKey: "plan" }))).toEqual({
    ok: false,
    error: { code: "workspace_not_found" },
  });
  expect(await findCreditBalance(deps, missing)).toBeNull();
});

/** A small deterministic generator, so a failing sequence is the same at every run. */
function sequence(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % n;
  };
}

// fails if: any movement writes the projection and the ledger apart (ADR-0146)
it("after a long mixed sequence the balance equals the ledger's sum", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);
  const next = sequence(1318);
  const reserved: string[] = [];
  const debited: string[] = [];
  let at = 0;

  for (let i = 0; i < 160; i++) {
    const key = `k${i}`;
    switch (next(7)) {
      case 0:
        await grantCredits(
          deps,
          acme,
          grant({
            idempotencyKey: key,
            kind: (["plan_monthly", "promotional", "top_up"] as const)[next(3)] ?? "top_up",
            amountMillicredits: 1 + next(5_000),
            expiresAt: next(4) === 0 ? null : day(at + 1 + next(10)),
          }),
        );
        break;
      case 1:
        if (
          (
            await reserveCredits(deps, acme, {
              idempotencyKey: key,
              amountMillicredits: 1 + next(800),
              actor: "system",
            })
          ).ok
        )
          reserved.push(key);
        break;
      case 2:
        if (
          (await debitCredits(deps, acme, { idempotencyKey: key, amountMillicredits: 1 + next(800), actor: "system" }))
            .ok
        )
          debited.push(key);
        break;
      case 3:
        if (reserved.length > 0)
          await releaseCredits(deps, acme, { idempotencyKey: reserved.shift() ?? "", actor: "system" });
        break;
      case 4:
        if (debited.length > 0)
          await refundCredits(deps, acme, { idempotencyKey: debited.shift() ?? "", actor: "system" });
        break;
      case 5:
        await adjustCredits(deps, acme, {
          idempotencyKey: key,
          amountMillicredits: next(2) === 0 ? 1 + next(500) : -(1 + next(500)),
          actor: "operator:gabriel",
          reason: "scenario",
        });
        break;
      default:
        at += 1 + next(3);
        moveTo(day(at));
        await expireDueCredits(deps);
    }
  }

  const balance = await balanceOf(deps, acme);
  const spendable = balance.grants
    .filter((g) => g.expiresAt === null || g.expiresAt > day(at))
    .reduce((sum, g) => sum + g.remainingMillicredits, 0);
  expect(balance.availableMillicredits).toBe(spendable);
  expect(balance.grants.every((g) => g.remainingMillicredits >= 0)).toBe(true);
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: the nightly check stays quiet when the projection no longer equals the ledger (ADR-0146)
it("the nightly check logs a balance that diverged from its ledger", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));
  await testWorker().db.$client.query(
    "update credit_balance set available_millicredits = 900 where workspace_id = $1",
    [acme.workspaceId],
  );

  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 1 });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      level: "error",
      msg: "credit balance diverged",
      workspaceId: acme.workspaceId,
      projectedAvailableMillicredits: 900,
      ledgerAvailableMillicredits: 1_000,
    }),
  );
});

// fails if: a grant or an entry of the ledger can be changed or deleted (ADR-0146)
it.each([
  "update credit_grant set amount_millicredits = 5 where workspace_id = $1",
  "delete from credit_grant where workspace_id = $1",
  "update credit_entry set amount_millicredits = 5 where workspace_id = $1",
  "delete from credit_entry where workspace_id = $1",
])("the ledger refuses: %s", async (statement) => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));

  await expect(testWorker().db.$client.query(statement, [acme.workspaceId])).rejects.toThrow(
    /credit_(grant|entry) only receives inserts/,
  );
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: one key moves the balance twice when an adjustment is sent again with the opposite sign (ADR-0146)
it("an adjustment key used with the opposite sign is refused, in either order", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  const by = { actor: "operator:gabriel", reason: "support" };
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));

  await adjustCredits(deps, acme, { idempotencyKey: "up", amountMillicredits: 100, ...by });
  expect(await adjustCredits(deps, acme, { idempotencyKey: "up", amountMillicredits: -100, ...by })).toEqual({
    ok: false,
    error: { code: "idempotency_key_reused" },
  });
  await adjustCredits(deps, acme, { idempotencyKey: "down", amountMillicredits: -100, ...by });
  expect(await adjustCredits(deps, acme, { idempotencyKey: "down", amountMillicredits: 100, ...by })).toEqual({
    ok: false,
    error: { code: "idempotency_key_reused" },
  });

  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 1_000 });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: a balance can grow past the point where its projection is no longer exact in a number (ADR-0146)
// A thousand movements, one transaction each, reach the limit: seconds on an idle database, more under the full suite.
it("a movement or a balance past the limit is refused", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  // One at a time: every movement waits on the workspace's balance row, so sent together they would queue for the
  // pool's connections past its timeout instead of for the lock.
  for (let i = 0; i < 1_000; i++) {
    const result = await grantCredits(
      deps,
      acme,
      grant({ idempotencyKey: `g${i}`, amountMillicredits: 1_000_000_000_000 }),
    );
    expect(result.ok).toBe(true);
  }

  expect(await grantCredits(deps, acme, grant({ idempotencyKey: "one-more", amountMillicredits: 1 }))).toEqual({
    ok: false,
    error: { code: "balance_limit_reached" },
  });
  expect(
    await debitCredits(deps, acme, { idempotencyKey: "huge", amountMillicredits: 1_000_000_000_001, actor: "system" }),
  ).toEqual({ ok: false, error: { code: "invalid_amount" } });
  expect(
    await debitCredits(deps, acme, { idempotencyKey: "one", amountMillicredits: 1, actor: "system" }),
  ).toMatchObject({
    ok: true,
  });
  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 999_999_999_999_999 });
  expect(await grantCredits(deps, acme, grant({ idempotencyKey: "refill", amountMillicredits: 1 }))).toMatchObject({
    ok: true,
  });
  expect(await refundCredits(deps, acme, { idempotencyKey: "one", actor: "system" })).toEqual({
    ok: false,
    error: { code: "balance_limit_reached" },
  });
  expect(await balanceOf(deps, acme)).toMatchObject({ availableMillicredits: 1_000_000_000_000_000 });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
}, 60_000);

// fails if: the nightly check skips a workspace whose projection row is gone while its ledger remains (ADR-0146)
it("the nightly check logs a ledger whose balance row is missing", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await grantCredits(deps, acme, grant({ idempotencyKey: "plan", amountMillicredits: 1_000 }));
  await testWorker().db.$client.query("delete from credit_balance where workspace_id = $1", [acme.workspaceId]);

  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 1 });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "credit balance diverged",
      workspaceId: acme.workspaceId,
      projectedAvailableMillicredits: null,
      ledgerAvailableMillicredits: 1_000,
    }),
  );
});
