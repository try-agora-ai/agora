import { expect, it } from "vitest";
import { spendCredits } from "../../testing/billing.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { findSpendPause, pauseFastSpenders, releaseSpendPause } from "./spend-velocity.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

// #1370 (ADR-0165): a workspace that spends more than a share of its cycle's pool in an hour has its Routines paused,
// once, its Owners told, and an Owner releases them.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const NOW = new Date("2027-01-10T09:00:00.000Z");
const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };
const MINUTE = 60_000;
const SWEEP = { poolPercent: 20 };
const byOperator = { actor: "operator:test" };

/** A clock the test moves, and the deps with the switch on (or off, with `null`). */
function setUp(billing: typeof ON | null = ON) {
  const clock = { at: NOW, now: () => clock.at };
  const deps = makeTestDeps({ clock, ...(billing && { billing }) });
  return { deps, clock };
}

/** The Starter plan: a pool of 10,000 credits (10,000,000 millicredits); 20% of it is 2,000,000. */
async function onStarter(deps: TestDeps, account = ada) {
  const owner = await ownerOfNewWorkspace(deps, account, account === ada ? "Acme" : "Globex");
  await setWorkspacePlan(deps, owner.auth, { plan: "starter", ...byOperator });
  return owner.auth;
}

const subjects = (deps: TestDeps) => deps.mailer.sent.map((email) => [email.to, email.subject]);
const PAUSED_SUBJECT = "Acme's Routines are paused: credits are being spent fast on Ágora";

// fails if: the detector pauses below the share, does not pause at it, pauses twice, or emails anyone but the Owners
it("the hour's spend reaching the share pauses once, and only the Owners are emailed, once", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  await personIn(deps, owner.workspaceId, bea, "owner");
  await personIn(deps, owner.workspaceId, cid, "manager");

  await spendCredits(deps, owner, 1_999_999);
  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 0 });
  expect(await findSpendPause(deps, owner)).toEqual({ ok: true, value: null });

  await spendCredits(deps, owner, 1);
  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 1 });
  await spendCredits(deps, owner, 3_000_000);
  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 0 });

  expect(subjects(deps)).toEqual([
    ["ada@acme.test", PAUSED_SUBJECT],
    ["bea@acme.test", PAUSED_SUBJECT],
  ]);
  expect(deps.mailer.sent[0]?.text).toBe(
    [
      "Acme spent 2,000 credits in the last hour: 20% of this cycle's 10,000.",
      "To keep a loop from spending the rest, its Routines don't fire on their own until an Owner resumes them.",
      "Messages, calls and Run now still work.",
      "",
      "An Owner resumes the Routines in Manage → Billing.",
    ].join("\n"),
  );
  expect(await findSpendPause(deps, owner)).toEqual({
    ok: true,
    value: { pausedAt: NOW, spentCredits: 2_000, poolCredits: 10_000 },
  });
});

// fails if: spend older than the hour still counts toward the share
it("the same spend over more than an hour does not pause", async () => {
  const { deps, clock } = setUp();
  const owner = await onStarter(deps);

  await spendCredits(deps, owner, 1_500_000);
  clock.at = new Date(NOW.getTime() + 61 * MINUTE);
  await spendCredits(deps, owner, 1_500_000);

  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 0 });
  expect(subjects(deps)).toEqual([]);
});

// fails if: the release does not end the pause, the spend before it pauses again at once, or new spend past the share
// after it never pauses again
it("an Owner releases the pause; only new spend past the share after the release pauses again", async () => {
  const { deps, clock } = setUp();
  const owner = await onStarter(deps);
  await spendCredits(deps, owner, 2_500_000);
  await pauseFastSpenders(deps, SWEEP);

  clock.at = new Date(NOW.getTime() + 5 * MINUTE);
  expect(await releaseSpendPause(deps, owner)).toEqual({ ok: true, value: { released: true } });
  expect(await releaseSpendPause(deps, owner)).toEqual({ ok: true, value: { released: false } });
  expect(await findSpendPause(deps, owner)).toEqual({ ok: true, value: null });

  clock.at = new Date(NOW.getTime() + 6 * MINUTE);
  await spendCredits(deps, owner, 1_999_999);
  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 0 });

  await spendCredits(deps, owner, 1);
  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 1 });
  expect(subjects(deps)).toEqual([
    ["ada@acme.test", PAUSED_SUBJECT],
    ["ada@acme.test", PAUSED_SUBJECT],
  ]);
});

// fails if: a Manager does not see the pause or releases it, a member sees or releases it, or one workspace's Owner
// reads or releases another's (#1378)
it("an Owner and a Manager see the pause, only the Owner releases it; the others find nothing", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  const manager = (await personIn(deps, owner.workspaceId, cid, "manager")).auth;
  const member = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const other = await onStarter(deps, linus);
  await spendCredits(deps, owner, 2_000_000);
  await pauseFastSpenders(deps, SWEEP);

  const notFound = { ok: false, error: { code: "not_found" } };
  expect(await findSpendPause(deps, manager)).toEqual({
    ok: true,
    value: { pausedAt: NOW, spentCredits: 2_000, poolCredits: 10_000 },
  });
  expect(await findSpendPause(deps, member)).toEqual(notFound);
  expect(await releaseSpendPause(deps, manager)).toEqual(notFound);
  expect(await releaseSpendPause(deps, member)).toEqual(notFound);
  expect(await findSpendPause(deps, other)).toEqual({ ok: true, value: null });
  expect(await releaseSpendPause(deps, other)).toEqual({ ok: true, value: { released: false } });

  expect(await findSpendPause(deps, owner)).toEqual({
    ok: true,
    value: { pausedAt: NOW, spentCredits: 2_000, poolCredits: 10_000 },
  });
});

// fails if: two sweeps at the same time pause, or email, twice
it("three sweeps at the same time pause once and email once", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  await spendCredits(deps, owner, 3_000_000);

  const swept = await Promise.all([
    pauseFastSpenders(deps, SWEEP),
    pauseFastSpenders(deps, SWEEP),
    pauseFastSpenders(deps, SWEEP),
  ]);

  expect(swept.reduce((sum, one) => sum + one.paused, 0)).toBe(1);
  expect(subjects(deps)).toEqual([["ada@acme.test", PAUSED_SUBJECT]]);
});

// fails if: a workspace in shadow (the switch off) or on the internal plan is paused, or one workspace's spend pauses
// another
it("the switch off, the internal plan and another workspace are never paused", async () => {
  const shadow = setUp(null);
  const inShadow = await onStarter(shadow.deps);
  await spendCredits(shadow.deps, inShadow, 9_000_000);
  expect(await pauseFastSpenders(shadow.deps, SWEEP)).toEqual({ paused: 0 });
  expect(await findSpendPause(shadow.deps, inShadow)).toEqual({ ok: true, value: null });

  const { deps } = setUp();
  const internal = (await ownerOfNewWorkspace(deps, bea, "Initech")).auth;
  await spendCredits(deps, internal, 9_000_000);
  const quiet = await onStarter(deps, linus);
  expect(await pauseFastSpenders(deps, SWEEP)).toEqual({ paused: 0 });
  expect(await findSpendPause(deps, internal)).toEqual({ ok: true, value: null });
  expect(await findSpendPause(deps, quiet)).toEqual({ ok: true, value: null });
  expect(subjects(shadow.deps)).toEqual([]);
  expect(subjects(deps)).toEqual([]);
});

// fails if: a sweep that read the hour before an Owner's release commits opens the pause again over the release
it("a sweep that meets a release under way waits for it, and does not pause again", async () => {
  const { deps } = setUp();
  const owner = await onStarter(deps);
  await spendCredits(deps, owner, 3_000_000);
  await pauseFastSpenders(deps, SWEEP);

  // A release under way: it holds the workspace's pause lock and has ended the open pause, not yet committed.
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spend_pause:${owner.workspaceId}`]);
    await holder.query(
      "update spend_pause set released_at = $2, released_by = $3 where workspace_id = $1 and released_at is null",
      [owner.workspaceId, new Date(NOW.getTime() + 1_000), owner.userId],
    );
    const sweep = await startAndWait(1, () => pauseFastSpenders(deps, SWEEP));
    await holder.query("commit");
    expect(await sweep.pending).toEqual({ paused: 0 });
  } finally {
    holder.release();
  }

  expect(await findSpendPause(deps, owner)).toEqual({ ok: true, value: null });
  expect(subjects(deps)).toEqual([["ada@acme.test", PAUSED_SUBJECT]]);
});
