import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { queueRuns } from "../runs/index.ts";
import { listRunUsageEvents, type RunCallUsage, recordRunCallUsage, runUsageProfile } from "./usage-events.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** A Run queued in a new workspace of `account`, and the call of it `recordRunCallUsage` takes, with known usage. */
async function runOf(deps: TestDeps, account: typeof ada): Promise<{ owner: AuthContext; call: RunCallUsage }> {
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
        cacheReadTokens: 200,
        cacheWriteTokens: 100,
        outputTokens: 500,
        reasoningTokens: 120,
        costMicroUsd: 6100,
        priceVersion: "2026-11-24",
        billingPath: "api",
      },
    },
  };
}

// fails if: a call written twice (a retried write, two readers of a dead worker's heartbeat) leaves two events
it("the same call recorded twice, at once, is one usage event", async () => {
  const deps = makeTestDeps();
  const { owner, call } = await runOf(deps, ada);

  const writes = await Promise.all(Array.from({ length: 5 }, () => recordRunCallUsage(deps, owner, call)));

  expect(writes.filter(Boolean)).toHaveLength(1);
  expect(await listRunUsageEvents(deps, owner, { runId: call.runId })).toMatchObject([
    {
      source: "run",
      runId: call.runId,
      agentId: call.agentId,
      roomId: call.roomId,
      requestedBy: owner.userId,
      model: "test-small",
      inputTokens: 1000,
      cacheReadTokens: 200,
      cacheWriteTokens: 100,
      outputTokens: 500,
      reasoningTokens: 120,
      costMicroUsd: 6100,
      priceVersion: "2026-11-24",
      multiplier: 3,
      billingPath: "api",
      usageKnown: true,
      callIndex: 1,
      idempotencyKey: `run_${call.runId}:attempt:wf-1:act-1:1:call:1`,
    },
  ]);
});

// fails if: a call whose usage never arrived is recorded as free and known, or without what it sent
it("a call whose usage never arrived is recorded unknown, with the input it sent and no price", async () => {
  const deps = makeTestDeps();
  const { owner, call } = await runOf(deps, ada);

  await recordRunCallUsage(deps, owner, { ...call, call: 2, usage: { known: false, sentInputTokens: 4321 } });

  expect(await listRunUsageEvents(deps, owner, { runId: call.runId })).toMatchObject([
    {
      callIndex: 2,
      usageKnown: false,
      inputTokens: 4321,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      costMicroUsd: 0,
      priceVersion: null,
      billingPath: null,
    },
  ]);
});

// fails if: a usage event can be changed or deleted after the fact
it.each(["update usage_event set cost_micro_usd = 0", "delete from usage_event"])(
  "the database refuses to change a usage event: %s",
  async (statement) => {
    const deps = makeTestDeps();
    const { owner, call } = await runOf(deps, ada);
    await recordRunCallUsage(deps, owner, call);

    await expect(testWorker().db.$client.query(`${statement} where run_id = $1`, [call.runId])).rejects.toThrow(
      /usage_event only receives inserts/,
    );

    expect(await listRunUsageEvents(deps, owner, { runId: call.runId })).toMatchObject([{ costMicroUsd: 6100 }]);
  },
);

// fails if: one workspace reads the usage of another's Run, or its key keeps the other from recording the same one
it("a workspace neither reads another's usage events nor collides with its keys", async () => {
  const deps = makeTestDeps();
  const acme = await runOf(deps, ada);
  const globex = await runOf(deps, linus);
  await recordRunCallUsage(deps, acme.owner, acme.call);

  expect(await listRunUsageEvents(deps, globex.owner, { runId: acme.call.runId })).toEqual([]);
  expect(await runUsageProfile(deps, globex.owner, { since: new Date(0) })).toEqual([]);
  // The same key in another workspace is another call.
  expect(await recordRunCallUsage(deps, globex.owner, { ...globex.call, runId: acme.call.runId })).toBe(true);
});

// fails if: the typical Run by model counts a call twice, averages the unknown calls in, or mixes models
it("the usage profile gives, by model, the Runs, the calls and each call's average of known tokens", async () => {
  const deps = makeTestDeps();
  const { owner, call } = await runOf(deps, ada);
  const known = call.usage.known ? call.usage : undefined;
  if (!known) throw new Error("unreachable");
  await recordRunCallUsage(deps, owner, call);
  await recordRunCallUsage(deps, owner, {
    ...call,
    call: 2,
    usage: { ...known, inputTokens: 3000, cacheReadTokens: 0, outputTokens: 100, reasoningTokens: 0 },
  });
  await recordRunCallUsage(deps, owner, { ...call, call: 3, usage: { known: false, sentInputTokens: 9999 } });
  await recordRunCallUsage(deps, owner, { ...call, attempt: "wf-1:act-2:1", model: "test-large" });

  expect(await runUsageProfile(deps, owner, { since: new Date(0) })).toEqual([
    {
      model: "test-large",
      runs: 1,
      calls: 1,
      unknownCalls: 0,
      avgInputTokens: 1000,
      avgCacheReadTokens: 200,
      avgCacheWriteTokens: 100,
      avgOutputTokens: 500,
      avgReasoningTokens: 120,
    },
    {
      model: "test-small",
      runs: 1,
      calls: 3,
      unknownCalls: 1,
      avgInputTokens: 2000,
      avgCacheReadTokens: 100,
      avgCacheWriteTokens: 100,
      avgOutputTokens: 300,
      avgReasoningTokens: 60,
    },
  ]);
  expect(await runUsageProfile(deps, owner, { since: new Date("2999-01-01T00:00:00.000Z") })).toEqual([]);
});
