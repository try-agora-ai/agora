import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { editAgent } from "../agents/index.ts";
import {
  debitRunCall,
  findCreditBalance,
  recordModelUsage,
  recordRunCallUsage,
  settleRunCredits,
  setWorkspacePlan,
} from "../billing/index.ts";
import { createCollection, grantAccess } from "../library/index.ts";
import { postMessage } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { recordRunSpent } from "./runs.repo.ts";
import { getCreditUsage } from "./workspace-usage.ts";

// #1340: Manage → Usage in credits, from the usage events (ADR-0148) and their debits (ADR-0151).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// São Paulo keeps UTC-3 all year, so a month there starts at 03:00 UTC.
const MARCH = {
  from: new Date("2026-03-01T03:00:00.000Z"),
  to: new Date("2026-04-01T03:00:00.000Z"),
  timeZone: "America/Sao_Paulo",
};

const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };

function depsAt(iso: string) {
  let now = new Date(iso);
  const deps = makeTestDeps({ clock: { now: () => now }, billing: ON });
  return { deps, at: (next: string) => (now = new Date(next)) };
}

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A workspace of `account` on the Starter plan, with a Run of Atlas asked for by its Owner. */
async function workspaceWithRun(deps: TestDeps, account: typeof ada) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, account);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, agentId, runId: run.runId };
}

/** One call of the Run, recorded and debited as the run worker does: `costMicroUsd` at a multiplier of 3. */
async function spend(
  deps: TestDeps,
  owner: AuthContext,
  run: { runId: string; roomId: string; agentId: string },
  call: number,
  costMicroUsd: number,
) {
  const usage = {
    ...run,
    requestedBy: owner.userId,
    model: "test-small",
    attempt: "wf-1:act-1:1",
    call,
    multiplier: 3,
    usage: {
      known: true as const,
      inputTokens: 1000,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
      outputTokens: 500,
      reasoningTokens: 100,
      costMicroUsd,
      priceVersion: "2026-11-24",
      billingPath: "api" as const,
    },
  };
  await recordRunCallUsage(deps, owner, usage);
  await debitRunCall(deps, owner, usage);
}

async function creditUsage(deps: TestDeps, auth: AuthContext) {
  const result = await getCreditUsage(deps, auth, MARCH);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

// fails if: a use outside the month or of another workspace counts, a day is cut at UTC midnight, the credits are not
// the debits of the ledger, or the Owner does not get what it cost in dollars and the profile by model
it("an Owner sees the month's credits by day, agent, person and source, equal to what the ledger debited", async () => {
  const { deps, at } = depsAt("2026-03-10T12:00:00.000Z");
  const run = await workspaceWithRun(deps, ada);
  const { owner } = run;
  const before = (await findCreditBalance(deps, owner))?.availableMillicredits;
  await spend(deps, owner, run, 1, 6_100); // 1,830 millicredits
  await spend(deps, owner, run, 2, 1_000); // 300
  at("2026-03-16T02:30:00.000Z"); // still March 15 in São Paulo
  await spend(deps, owner, run, 3, 2_000); // 600
  at("2026-04-01T03:00:00.000Z"); // April in São Paulo: out of the month
  await spend(deps, owner, run, 4, 9_000);
  const other = await workspaceWithRun(deps, linus);
  at("2026-03-10T12:00:00.000Z");
  await spend(deps, other.owner, other, 1, 50_000);

  const usage = await creditUsage(deps, owner);

  expect(usage.total).toEqual({ count: 3, millicredits: 2_730 });
  expect(usage.days).toEqual([
    { day: "2026-03-10", count: 2, millicredits: 2_130 },
    { day: "2026-03-15", count: 1, millicredits: 600 },
  ]);
  expect(usage.agents).toEqual([{ agentId: run.agentId, agentName: "Atlas", count: 3, millicredits: 2_730 }]);
  expect(usage.people).toEqual([{ userId: owner.userId, name: "Ada", count: 3, millicredits: 2_730 }]);
  expect(usage.sources).toEqual([{ source: "run", count: 3, millicredits: 2_730 }]);
  expect(usage.money).toEqual({
    costMicroUsd: 9_100,
    models: [
      {
        model: "test-small",
        runs: 1,
        calls: 3,
        unknownCalls: 0,
        avgInputTokens: 1000,
        avgCacheReadTokens: 200,
        avgCacheWriteTokens: 0,
        avgOutputTokens: 500,
        avgReasoningTokens: 100,
      },
    ],
  });
  // The ledger moved by the same credits: the month's 2,730 and April's 2,700 (the Run's reserve held before both).
  expect(before).toBe(9_995_000);
  expect((await findCreditBalance(deps, owner))?.availableMillicredits).toBe(9_995_000 - 2_730 - 2_700);
});

// fails if: a Manager is refused the credits, or gets money; or a member sees Usage at all
it("a Manager sees the credits but never what they cost in dollars, and a member sees nothing", async () => {
  const { deps } = depsAt("2026-03-10T12:00:00.000Z");
  const run = await workspaceWithRun(deps, ada);
  await spend(deps, run.owner, run, 1, 6_100);
  const manager = (await personIn(deps, run.owner.workspaceId, bea, "manager")).auth;
  const member = (await personIn(deps, run.owner.workspaceId, cid, "member")).auth;

  const seen = await creditUsage(deps, manager);

  expect(seen.total).toEqual({ count: 1, millicredits: 1_830 });
  expect(seen.money).toBeNull();
  expect(await getCreditUsage(deps, member, MARCH)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: a use whose Run failed because of the provider still counts the credits it gave back
it("a refunded use counts as a use, for no credits, as the ledger gave them back", async () => {
  const { deps } = depsAt("2026-03-10T12:00:00.000Z");
  const run = await workspaceWithRun(deps, ada);
  await spend(deps, run.owner, run, 1, 6_100);

  await settleRunCredits(deps, run.owner, { runId: run.runId, refund: true });

  expect((await creditUsage(deps, run.owner)).total).toEqual({ count: 1, millicredits: 0 });
  expect((await findCreditBalance(deps, run.owner))?.availableMillicredits).toBe(10_000_000);
});

// fails if: Usage names, to a Manager, an agent they would not see outside the Rooms (ADR-0106, ADR-0107), or hides
// from them one they see, or from the Owner, who sees every agent
it("Usage names to a Manager only the agents they see, and to the Owner all of them", async () => {
  const { deps } = depsAt("2026-03-10T12:00:00.000Z");
  const run = await workspaceWithRun(deps, ada);
  const { owner } = run;
  const manager = (await personIn(deps, owner.workspaceId, bea, "manager")).auth;
  await spend(deps, owner, run, 1, 1_000);
  const people = await createCollection(deps, owner, { name: "People", items: [] });
  if (!people.ok) throw new Error(people.error.code);
  const edited = await editAgent(deps, owner, run.agentId, { ...ATLAS, collectionIds: [people.value.id] });
  if (!edited.ok) throw new Error(edited.error.code);
  const names = async (auth: AuthContext) => (await creditUsage(deps, auth)).agents.map((agent) => agent.agentName);

  expect(await names(owner)).toEqual(["Atlas"]);
  expect(await names(manager)).toEqual(["Hidden agent"]);
  const granted = await grantAccess(deps, owner, { collectionId: people.value.id, userId: manager.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  expect(await names(manager)).toEqual(["Atlas"]);
});

// fails if: a use outside a Run without an agent or a person (#1338: the Room memory) is left out of the total and its
// source, or shows as an agent or a person with no id
it("a use of the Room memory counts in the total and its source, never as an agent or a person", async () => {
  const { deps, at } = depsAt("2026-03-10T15:00:00.000Z");
  const { owner, roomId } = await workspaceWithRun(deps, ada);
  at("2026-03-10T15:00:00.000Z");

  await recordModelUsage(deps, owner, {
    source: "memory",
    subject: `room_${roomId}`,
    attempt: "wf-1:act-1:1",
    call: 1,
    model: "gpt-6-luna",
    roomId,
    usage: {
      inputTokens: 1000,
      outputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 1100,
      costUsd: 0.001,
      billingPath: "api",
      priceVersion: "2026-11-24",
    },
  });

  const usage = await creditUsage(deps, owner);
  expect({ total: usage.total, sources: usage.sources, agents: usage.agents, people: usage.people }).toEqual({
    total: { count: 1, millicredits: 300 },
    sources: [{ source: "memory", count: 1, millicredits: 300 }],
    agents: [],
    people: [],
  });
});

/**
 * #1348: a Run as Runs were before the usage events (ADR-0148): a message of the Owner, the Run that answers it, and
 * what it spent recorded on the Run only.
 */
async function runBeforeUsageEvents(
  deps: TestDeps,
  run: { owner: AuthContext; roomId: string; agentId: string },
  spent: { costMicroUsd: number; billingPath: "api" | "subscription" } | null,
) {
  const text = "@Atlas once more";
  const message = await postMessage(deps, run.owner, {
    roomId: run.roomId,
    eventId: randomUUID(),
    text,
    ...mentionOf(text, run.agentId),
  });
  if (!message.ok) throw new Error(message.error.code);
  const [queued] = await queueRuns(deps, run.owner, {
    roomId: run.roomId,
    triggerSeq: message.value.event.seq,
    agentIds: [run.agentId],
  });
  if (!queued) throw new Error("no run was queued");
  if (spent === null) return;
  await recordRunSpent(deps.db, run.owner, {
    runId: queued.runId,
    spent: { steps: 2, activeMs: 1_000, costMicroUsd: spent.costMicroUsd },
    inputTokens: 1_000,
    outputTokens: 100,
    unknownUsageCalls: 0,
    billingPath: spent.billingPath,
  });
}

// fails if: a Run from before the usage events is left out of Usage, counts on a day, agent or person other than its
// own, is not told apart as its own source, is billed other than its cost at the multiplier rounded up once (a Run by the subscription at none), counts
// twice when it also has usage events, debits the ledger, or counts in another workspace
it("a Run from before the usage events counts in Usage, estimated from the Run, once and with no debit", async () => {
  const { deps, at } = depsAt("2026-03-05T12:00:00.000Z");
  const run = await workspaceWithRun(deps, ada);
  const { owner } = run;
  await runBeforeUsageEvents(deps, run, { costMicroUsd: 10_001, billingPath: "api" }); // 3,001 millicredits
  at("2026-03-07T02:00:00.000Z"); // still March 6 in São Paulo
  await runBeforeUsageEvents(deps, run, { costMicroUsd: 5_000, billingPath: "subscription" }); // none
  await runBeforeUsageEvents(deps, run, null); // never called the model: no use
  at("2026-03-10T12:00:00.000Z");
  // Each of the four Runs holds its reserve of 5,000 (ADR-0151).
  const before = (await findCreditBalance(deps, owner))?.availableMillicredits;
  // The Run of the workspace (queued on March 5) has usage events and what it spent on its row as well.
  await spend(deps, owner, run, 1, 6_100); // 1,830
  await recordRunSpent(deps.db, owner, {
    runId: run.runId,
    spent: { steps: 1, activeMs: 1_000, costMicroUsd: 6_100 },
    inputTokens: 1_000,
    outputTokens: 500,
    unknownUsageCalls: 0,
    billingPath: "api",
  });
  const other = await workspaceWithRun(deps, linus);
  await runBeforeUsageEvents(deps, other, { costMicroUsd: 90_000, billingPath: "api" });

  const usage = await creditUsage(deps, owner);

  expect(usage.total).toEqual({ count: 3, millicredits: 4_831 });
  expect(usage.days).toEqual([
    { day: "2026-03-05", count: 1, millicredits: 3_001 },
    { day: "2026-03-06", count: 1, millicredits: 0 },
    { day: "2026-03-10", count: 1, millicredits: 1_830 },
  ]);
  expect(usage.agents).toEqual([{ agentId: run.agentId, agentName: "Atlas", count: 3, millicredits: 4_831 }]);
  expect(usage.people).toEqual([{ userId: owner.userId, name: "Ada", count: 3, millicredits: 4_831 }]);
  expect(usage.sources).toEqual([
    { source: "run", count: 1, millicredits: 1_830 },
    { source: "run_estimated", count: 2, millicredits: 3_001 },
  ]);
  expect(usage.money?.costMicroUsd).toBe(21_101);
  expect(await creditUsage(deps, owner)).toEqual(usage);
  // Only the call with a usage event was debited.
  expect(before).toBe(9_980_000);
  expect((await findCreditBalance(deps, owner))?.availableMillicredits).toBe(9_980_000 - 1_830);
  expect((await creditUsage(deps, other.owner)).sources).toEqual([
    { source: "run_estimated", count: 1, millicredits: 27_000 },
  ]);
});

// fails if: a Run from before the usage events is billed at a multiplier other than the one in force
it("a Run from before the usage events is estimated at the multiplier in force", async () => {
  const deps = makeTestDeps({
    clock: { now: () => new Date("2026-03-05T12:00:00.000Z") },
    billing: { ...ON, multiplier: 2.5 },
  });
  const run = await workspaceWithRun(deps, ada);

  await runBeforeUsageEvents(deps, run, { costMicroUsd: 1_001, billingPath: "api" }); // 250.25, rounded up

  expect((await creditUsage(deps, run.owner)).sources).toEqual([
    { source: "run_estimated", count: 1, millicredits: 251 },
  ]);
});
