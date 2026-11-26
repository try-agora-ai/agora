import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import {
  debitRunCall,
  grantCredits,
  listAgentCreditCaps,
  recordRunCallUsage,
  setAgentCreditCap,
  setWorkspacePlan,
} from "../billing/index.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// #1369 (ADR-0164): an agent's credit caps, daily (UTC) and for the plan's cycle. `hard` refuses a new Run of the agent
// at its admission with a line of its own; `warn` admits it and only records it.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };

// makeTestDeps' clock stands at 2026-01-01T00:00:00Z: the cycle starts two days before, and a spend lands yesterday.
const CYCLE_START = new Date("2025-12-30T00:00:00Z");
const YESTERDAY = new Date("2025-12-31T12:00:00Z");
const at = (deps: TestDeps, now: Date): TestDeps => ({ ...deps, clock: { now: () => now } });

/** Ada's workspace on a plan of its own since `CYCLE_START`, with plenty of credits, and Atlas in its Room. */
async function workspaceWithAtlas(deps: TestDeps, account = ada) {
  const setup = await roomWithAgent(deps, account, "hello");
  const before = at(deps, CYCLE_START);
  await setWorkspacePlan(before, setup.owner, { plan: "enterprise", actor: "operator:test" });
  const granted = await grantCredits(before, setup.owner, {
    kind: "top_up",
    amountMillicredits: 10_000_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "test-credits",
  });
  if (!granted.ok) throw new Error(granted.error.code);
  return setup;
}

/** A Run of `agentId` that spent `credits` (and a bit more: the debit rounds up), at the clock of `deps`. */
async function spent(
  deps: TestDeps,
  setup: { owner: AuthContext; roomId: string; requestSeq: number },
  agentId: string,
  credits: number,
) {
  const [run] = await queueRuns(deps, setup.owner, {
    roomId: setup.roomId,
    triggerSeq: setup.requestSeq,
    agentIds: [agentId],
  });
  if (!run) throw new Error("no run was queued");
  const call = {
    runId: run.runId,
    agentId,
    roomId: setup.roomId,
    requestedBy: setup.owner.userId,
    model: ATLAS.model,
    attempt: "wf-1:act-1:1",
    call: 1,
    multiplier: 3,
    // creditsOf: ⌈µUSD × 300 ÷ 1,000⌉ millicredits.
    usage: {
      known: true as const,
      inputTokens: 1000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 500,
      reasoningTokens: 0,
      costMicroUsd: Math.ceil((credits * 1_000 * 1_000) / 300),
      priceVersion: "2026-11-24",
      billingPath: "api" as const,
    },
  };
  await recordRunCallUsage(deps, setup.owner, call);
  await debitRunCall(deps, setup.owner, call);
}

async function capAtlas(
  deps: TestDeps,
  owner: AuthContext,
  agentId: string,
  cap: { mode: "hard" | "warn"; dailyCredits: number | null; cycleCredits: number | null },
) {
  const set = await setAgentCreditCap(deps, owner, { agentId, ...cap });
  if (!set.ok) throw new Error(set.error.code);
}

/** The owner asks the agent in the Room: the states its Run went through, with the reason of an end. */
async function ask(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const text = "@Atlas sum it up";
  const posted = await postMessageAndRequestRuns(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text,
    ...mentionOf(text, agentId),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const log = await listRoomEvents(deps, owner, { roomId, after: posted.value.event.seq - 1, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "run.state_changed" && event.payload.agentId === agentId
      ? [`${event.author.type}:${event.payload.status}${"reason" in event.payload ? `:${event.payload.reason}` : ""}`]
      : [],
  );
}

// fails if: an agent past its daily cap in hard mode starts a Run, or its refusal is not a line of the system
it("hard, the daily cap reached: the agent's new Run is refused at its admission with agent_cap", async () => {
  const deps = makeTestDeps({ billing: ON });
  const setup = await workspaceWithAtlas(deps);
  await capAtlas(deps, setup.owner, setup.agentId, { mode: "hard", dailyCredits: 10, cycleCredits: null });
  await spent(deps, setup, setup.agentId, 10);

  expect(await ask(deps, setup.owner, setup.roomId, setup.agentId)).toEqual([
    "system:queued",
    "system:limit_reached:agent_cap",
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "run admission refused").at(-1)).toMatchObject({
    reason: "agent_cap",
  });
});

// fails if: the cycle's cap ignores a spend of an earlier day, or the daily cap counts a spend of an earlier day
it("hard, a spend yesterday: the cycle's cap refuses, a daily cap alone admits", async () => {
  const deps = makeTestDeps({ billing: ON });
  const setup = await workspaceWithAtlas(deps);
  await spent(at(deps, YESTERDAY), setup, setup.agentId, 10);

  await capAtlas(deps, setup.owner, setup.agentId, { mode: "hard", dailyCredits: 10, cycleCredits: null });
  expect(await ask(deps, setup.owner, setup.roomId, setup.agentId)).toEqual(["system:queued"]);

  await capAtlas(deps, setup.owner, setup.agentId, { mode: "hard", dailyCredits: null, cycleCredits: 10 });
  expect(await ask(deps, setup.owner, setup.roomId, setup.agentId)).toEqual([
    "system:queued",
    "system:limit_reached:agent_cap",
  ]);
});

// fails if: warn mode refuses the Run, or reaching a cap in warn mode is not recorded
it("warn, both caps reached: the Run is admitted and the cap reached is recorded", async () => {
  const deps = makeTestDeps({ billing: ON });
  const setup = await workspaceWithAtlas(deps);
  await capAtlas(deps, setup.owner, setup.agentId, { mode: "warn", dailyCredits: 10, cycleCredits: 10 });
  await spent(deps, setup, setup.agentId, 12);

  expect(await ask(deps, setup.owner, setup.roomId, setup.agentId)).toEqual(["system:queued"]);
  expect(deps.logger.lines.filter((line) => line.msg === "agent credit cap reached")).toEqual([
    expect.objectContaining({ mode: "warn" }),
  ]);
});

// fails if: one agent's spend counts against another agent's cap
it("another agent of the workspace is not held by Atlas's spend", async () => {
  const deps = makeTestDeps({ billing: ON });
  const setup = await workspaceWithAtlas(deps);
  const iris = await createAgent(deps, setup.owner, { ...ATLAS, name: "Iris" });
  if (!iris.ok) throw new Error(iris.error.code);
  await capAtlas(deps, setup.owner, iris.value.id, { mode: "hard", dailyCredits: 10, cycleCredits: null });
  await spent(deps, setup, setup.agentId, 50);

  const caps = await listAgentCreditCaps(deps, setup.owner);
  if (!caps.ok) throw new Error(caps.error.code);
  expect(caps.value.map(({ name, spentTodayCredits }) => ({ name, spentTodayCredits }))).toEqual([
    { name: "Atlas", spentTodayCredits: 50 },
    { name: "Iris", spentTodayCredits: 0 },
  ]);
});

// fails if: a cap holds a workspace in shadow (the switch off, or the internal plan)
it("with the switch off, or on the internal plan, a cap reached refuses nothing", async () => {
  const off = makeTestDeps();
  const acme = await workspaceWithAtlas(off);
  await capAtlas(off, acme.owner, acme.agentId, { mode: "hard", dailyCredits: 10, cycleCredits: null });
  await spent(off, acme, acme.agentId, 20);

  const on = makeTestDeps({ billing: ON });
  const globex = await roomWithAgent(on, linus, "hello");
  await capAtlas(on, globex.owner, globex.agentId, { mode: "hard", dailyCredits: 10, cycleCredits: null });
  await spent(on, globex, globex.agentId, 20);

  expect(await ask(off, acme.owner, acme.roomId, acme.agentId)).toEqual(["system:queued"]);
  expect(await ask(on, globex.owner, globex.roomId, globex.agentId)).toEqual(["system:queued"]);
});

// fails if: a member sets a cap, a Manager cannot, or a cap reaches an agent of another workspace (#1378)
it("an Owner and a Manager set a cap, only on an agent of the workspace; a member cannot", async () => {
  const deps = makeTestDeps({ billing: ON });
  const acme = await workspaceWithAtlas(deps);
  const globex = await workspaceWithAtlas(deps, linus);
  const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
  const member = await personIn(deps, acme.owner.workspaceId, bob, "member");
  const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
  const manager = await personIn(deps, acme.owner.workspaceId, grace, "manager");
  const cap = { mode: "hard" as const, dailyCredits: 10, cycleCredits: null };

  expect(await setAgentCreditCap(deps, member.auth, { agentId: acme.agentId, ...cap })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
  expect(await setAgentCreditCap(deps, acme.owner, { agentId: globex.agentId, ...cap })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
  expect(await setAgentCreditCap(deps, manager.auth, { agentId: globex.agentId, ...cap })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
  expect(await setAgentCreditCap(deps, manager.auth, { agentId: acme.agentId, ...cap })).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await listAgentCreditCaps(deps, member.auth)).toEqual({ ok: false, error: { code: "not_found" } });
  const acmeCaps = await listAgentCreditCaps(deps, manager.auth);
  if (!acmeCaps.ok) throw new Error(acmeCaps.error.code);
  expect(acmeCaps.value.map((agent) => agent.cap)).toEqual([cap]);
  const globexCaps = await listAgentCreditCaps(deps, globex.owner);
  if (!globexCaps.ok) throw new Error(globexCaps.error.code);
  expect(globexCaps.value.map((agent) => agent.cap)).toEqual([null]);
});
