import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { heldPlanWithCredits } from "../../testing/billing.ts";
import { fakeCallMedia } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { findCreditBalance, grantCredits, listCallUsageEvents, setWorkspacePlan } from "../billing/index.ts";
import { listEvents } from "../rooms/index.ts";
import { joinCallAsBridge } from "./call-bridge.ts";
import { type CallUsageWindow, receiveCallUsage } from "./call-usage.ts";
import { listCallAgents, setCallAgentPresence } from "./calls.repo.ts";
import { startCall } from "./start-call.ts";

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada Quokka-1339-canary" };
const ZED = { subject: "zed", email: "zed@globex.test", name: "Zed" };

const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000, multipliers: { voice: 3, meeting: 2 } };
const T0 = Date.parse("2026-11-24T10:00:00.000Z");
const minute = (n: number) => new Date(T0 + n * 60_000);

/** Deps whose clock the test moves. */
function depsAt(billing?: typeof ON) {
  const at = { now: T0 };
  const deps = makeTestDeps({
    callMedia: fakeCallMedia(),
    clock: { now: () => new Date(at.now) },
    ...(billing && { billing }),
  });
  return { deps, at };
}

async function callOf(deps: ReturnType<typeof makeTestDeps>, account = ADA) {
  const { owner, roomId, agentId } = await roomWithAgent(deps, account);
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  return { owner, roomId, agentId, callId: started.value.callId };
}

const transcribed = (owner: AuthContext, n: number, ms: number): CallUsageWindow => ({
  source: "call_transcription",
  participant: { kind: "user", id: owner.userId },
  windowStart: minute(n),
  ms,
});
const session = (agentId: string, n: number, ms = 60_000): CallUsageWindow => ({
  source: "call_session",
  participant: { kind: "agent", id: agentId },
  windowStart: minute(n),
  ms,
});

const summary = (events: Awaited<ReturnType<typeof listCallUsageEvents>>) =>
  events.map((one) => ({
    source: one.source,
    minute: ((one.windowStart?.getTime() ?? 0) - T0) / 60_000,
    ms: one.quantityMs,
    cost: one.costMicroUsd,
    known: one.usageKnown,
  }));

// fails if: a minute sent again is written twice, or minutes sent out of order add up to anything but their sum
it("a minute sent again is written once, and minutes out of order add up right", async () => {
  const { deps } = depsAt();
  const { owner, callId } = await callOf(deps);

  for (const windows of [
    [transcribed(owner, 2, 30_000)],
    [transcribed(owner, 1, 12_000)],
    [transcribed(owner, 2, 30_000)],
  ]) {
    expect(await receiveCallUsage(deps, { callId, reporter: "bridge", windows })).toEqual({
      ok: true,
      value: { leave: false },
    });
  }

  const events = await listCallUsageEvents(deps, owner, { callId });
  // US$ 0.017 a minute: 12 s is 3,400 µUSD, 30 s 8,500.
  expect(summary(events)).toEqual([
    { source: "call_transcription", minute: 1, ms: 12_000, cost: 3_400, known: true },
    { source: "call_transcription", minute: 2, ms: 30_000, cost: 8_500, known: true },
  ]);
  expect(events.map((one) => one.idempotencyKey)).toEqual([
    `${toPublicId("call", callId)}:call_transcription:${toPublicId("user", owner.userId)}:2026-11-24T10:01:00.000Z`,
    `${toPublicId("call", callId)}:call_transcription:${toPublicId("user", owner.userId)}:2026-11-24T10:02:00.000Z`,
  ]);
});

// fails if: a minute of an agent's session that was never reported vanishes, or the real report that comes late is
// lost under the unknown one, or the unknown minute is billed
it("a session minute never reported is unknown usage, and a late report of it still counts", async () => {
  const { deps } = depsAt(ON);
  const { owner, callId, agentId } = await callOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 1_000_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "plenty",
  });

  await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [session(agentId, 0)] });
  await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [session(agentId, 2)] });
  await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [session(agentId, 1)] });

  expect(summary(await listCallUsageEvents(deps, owner, { callId }))).toEqual([
    { source: "call_session", minute: 0, ms: 60_000, cost: 50_000, known: true },
    { source: "call_session", minute: 1, ms: 60_000, cost: 50_000, known: true },
    { source: "call_session", minute: 1, ms: 0, cost: 0, known: false },
    { source: "call_session", minute: 2, ms: 60_000, cost: 50_000, known: true },
  ]);
  // Three known minutes of US$ 0.05 at 3: 15 credits each.
  expect((await findCreditBalance(deps, owner))?.availableMillicredits).toBe(1_000_000 - 45_000);
});

// fails if: one workspace's call takes another's minutes, or reads them
it("a call's minutes are its workspace's only", async () => {
  const { deps } = depsAt();
  const ada = await callOf(deps);
  const zed = await callOf(deps, ZED);

  await receiveCallUsage(deps, { callId: ada.callId, reporter: "bridge", windows: [transcribed(ada.owner, 0, 1_000)] });

  expect(await listCallUsageEvents(deps, zed.owner, { callId: ada.callId })).toEqual([]);
  expect(await listCallUsageEvents(deps, zed.owner, { callId: zed.callId })).toEqual([]);
  expect(await listCallUsageEvents(deps, ada.owner, { callId: ada.callId })).toHaveLength(1);
  // An agent of another workspace's call is no participant of this one.
  expect(
    await receiveCallUsage(deps, { callId: ada.callId, reporter: "bridge", windows: [session(zed.agentId, 0)] }),
  ).toEqual({ ok: false, error: { code: "call_not_found" } });
});

// fails if: a service reports a use it does not measure (the gateway an agent's voice, the bridge the meeting)
it("each service reports only its own uses", async () => {
  const { deps } = depsAt();
  const { owner, callId } = await callOf(deps);

  expect(
    await receiveCallUsage(deps, { callId, reporter: "gateway", windows: [transcribed(owner, 0, 1_000)] }),
  ).toEqual({ ok: false, error: { code: "call_not_found" } });
  expect(
    await receiveCallUsage(deps, {
      callId,
      reporter: "bridge",
      windows: [{ source: "meeting", participant: { kind: "call" }, windowStart: minute(0), ms: 1 }],
    }),
  ).toEqual({ ok: false, error: { code: "call_not_found" } });
  expect(await listCallUsageEvents(deps, owner, { callId })).toEqual([]);
});

// fails if: a person's name reaches the log or a usage event
it("no name of a person reaches the log or the usage events", async () => {
  const { deps } = depsAt();
  const { owner, callId, agentId } = await callOf(deps);

  await receiveCallUsage(deps, {
    callId,
    reporter: "bridge",
    windows: [transcribed(owner, 0, 5_000), session(agentId, 0)],
  });

  expect(JSON.stringify(deps.logger.lines)).not.toContain("Quokka-1339-canary");
  expect(JSON.stringify(await listCallUsageEvents(deps, owner, { callId }))).not.toContain("Quokka-1339-canary");
  // The control: the canary is the name of who was transcribed.
  expect(ADA.name).toContain("Quokka-1339-canary");
});

// fails if: out of credits with billing enforced, the Room is not told, the agents leave before 5 minutes or never,
// the bridge brings them back in, or credits coming back do not bring them back
it("out of credits, the Room is told once and the agents leave 5 minutes later until credits come back", async () => {
  const { deps, at } = depsAt(ON);
  const { owner, roomId, callId } = await callOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 10_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "first",
  });
  const report = (n: number) =>
    receiveCallUsage(deps, { callId, reporter: "bridge", windows: [transcribed(owner, n, 60_000)] });

  // 60 s of transcription is US$ 0.017, 5.1 credits at 3: the second minute spends the last of the 10.
  expect(await report(0)).toEqual({ ok: true, value: { leave: false } });
  at.now = minute(2).getTime();
  expect(await report(1)).toEqual({ ok: true, value: { leave: false } });
  at.now = minute(6).getTime();
  expect(await report(5)).toEqual({ ok: true, value: { leave: false } });
  expect(await joinCallAsBridge(deps, callId)).toMatchObject({ ok: true, value: { agents: [{ name: "Atlas" }] } });
  at.now = minute(7).getTime();
  expect(await report(6)).toEqual({ ok: true, value: { leave: true } });
  expect(await joinCallAsBridge(deps, callId)).toMatchObject({ ok: true, value: { agents: [] } });

  const lines = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(lines.filter((event) => event.type === "call.out_of_credits")).toHaveLength(1);

  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 100_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "second",
  });
  expect(await joinCallAsBridge(deps, callId)).toMatchObject({ ok: true, value: { agents: [{ name: "Atlas" }] } });
  expect(await report(7)).toEqual({ ok: true, value: { leave: false } });
});

// fails if: a call started without credits takes its agents in, or the switch off changes anything
it("a new call without credits gets no agents, and with the switch off nothing changes", async () => {
  const enforced = depsAt(ON);
  const started = await callOf(enforced.deps);
  await setWorkspacePlan(enforced.deps, started.owner, { plan: "enterprise", actor: "operator:test" });

  expect(await joinCallAsBridge(enforced.deps, started.callId)).toMatchObject({ ok: true, value: { agents: [] } });
  const lines = await listEvents(enforced.deps.db, started.owner, { roomId: started.roomId, after: 0, limit: 100 });
  expect(lines.filter((event) => event.type === "call.out_of_credits")).toHaveLength(1);

  const off = depsAt();
  const other = await callOf(off.deps, ZED);
  await setWorkspacePlan(off.deps, other.owner, { plan: "enterprise", actor: "operator:test" });
  expect(await joinCallAsBridge(off.deps, other.callId)).toMatchObject({
    ok: true,
    value: { agents: [{ name: "Atlas" }] },
  });
  expect(
    await receiveCallUsage(off.deps, {
      callId: other.callId,
      reporter: "bridge",
      windows: [session(other.agentId, 0)],
    }),
  ).toEqual({ ok: true, value: { leave: false } });
});

// fails if: a call whose agent is already in it, with no billable minute yet, is taken for a new call when the credits
// run out, and loses its agents at once instead of after the grace (#1339, review)
it("a call under way with nothing billed yet keeps its agents for the grace when the credits run out", async () => {
  const { deps, at } = depsAt(ON);
  const { owner, roomId, callId } = await callOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  const [agent] = await listCallAgents(deps.db, owner, callId);
  if (!agent) throw new Error("the call has no agent");
  await setCallAgentPresence(deps.db, owner, agent.id, "in_call", deps.clock.now());

  expect(await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [] })).toEqual({
    ok: true,
    value: { leave: false },
  });
  at.now = minute(5).getTime();
  expect(await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [] })).toEqual({
    ok: true,
    value: { leave: true },
  });
  const lines = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(lines.filter((event) => event.type === "call.out_of_credits")).toHaveLength(1);
});

// fails if: with the switch on, a new call of a workspace whose plan is held takes its agents in because it has
// credits left (#1349, ADR-0152: the rule of the calls is the one of the credits)
it("a new call of a held plan gets no agents with the switch on, though it has credits", async () => {
  const deps = makeTestDeps({
    callMedia: fakeCallMedia(),
    clock: { now: () => new Date(T0) },
    billing: ON,
    payments: new FakePaymentProvider(),
  });
  const started = await callOf(deps);
  await heldPlanWithCredits(deps, started.owner);

  expect(await joinCallAsBridge(deps, started.callId)).toMatchObject({ ok: true, value: { agents: [] } });
  expect((await findCreditBalance(deps, started.owner))?.availableMillicredits).toBe(10_000_000);
  const lines = await listEvents(deps.db, started.owner, { roomId: started.roomId, after: 0, limit: 100 });
  expect(lines.filter((event) => event.type === "call.out_of_credits")).toHaveLength(1);
});

/** The media server says the call's agents came in, now. */
async function agentsEnter(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, callId: string) {
  for (const one of await listCallAgents(deps.db, owner, callId)) {
    await setCallAgentPresence(deps.db, owner, one.id, "in_call", deps.clock.now());
  }
}

/** A workspace on Starter, with credits to spare, its agents in the call: only the silence makes them leave. */
async function enforcedCallOf(deps: ReturnType<typeof makeTestDeps>, account = ADA) {
  const started = await callOf(deps, account);
  await setWorkspacePlan(deps, started.owner, { plan: "starter", actor: "operator:test" });
  await agentsEnter(deps, started.owner, started.callId);
  return started;
}

// fails if: the agents leave a call someone spoke in within 10 minutes, stay past 10 silent minutes, the Room is not
// told (or told twice), the next join still brings them in, or another workspace's call is touched (#1370, ADR-0165)
it("with billing enforced, the agents leave a call no one spoke in for 10 minutes, and the Room says why once", async () => {
  const { deps, at } = depsAt(ON);
  const { owner, roomId, agentId, callId } = await enforcedCallOf(deps);
  const other = await enforcedCallOf(deps, ZED);
  const report = (windows: CallUsageWindow[], id = callId) =>
    receiveCallUsage(deps, { callId: id, reporter: "bridge", windows });

  at.now = minute(3).getTime();
  expect(await report([transcribed(owner, 2, 5_000), session(agentId, 2)])).toEqual({
    ok: true,
    value: { leave: false },
  });
  at.now = minute(12).getTime();
  expect(await report([session(agentId, 11)])).toEqual({ ok: true, value: { leave: false } });
  expect(await report([transcribed(other.owner, 11, 4_000)], other.callId)).toEqual({
    ok: true,
    value: { leave: false },
  });

  at.now = minute(13).getTime();
  expect(await report([session(agentId, 12)])).toEqual({ ok: true, value: { leave: true } });
  expect(await report([])).toEqual({ ok: true, value: { leave: true } });
  expect(await joinCallAsBridge(deps, callId)).toMatchObject({ ok: true, value: { agents: [] } });
  expect(await report([], other.callId)).toEqual({ ok: true, value: { leave: false } });
  expect(await joinCallAsBridge(deps, other.callId)).toMatchObject({
    ok: true,
    value: { agents: [{ name: "Atlas" }] },
  });

  const lines = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(
    lines.filter((event) => event.type === "call.agents_idle").map((event) => [event.author, event.payload]),
  ).toEqual([[{ type: "system" }, { callId, idleMinutes: 10 }]]);
  const otherLines = await listEvents(deps.db, other.owner, { roomId: other.roomId, after: 0, limit: 100 });
  expect(otherLines.filter((event) => event.type === "call.agents_idle")).toEqual([]);
});

// fails if: a silent call loses its agents with the switch off or on the internal plan
it("with the switch off, or on the internal plan, a silent call keeps its agents", async () => {
  for (const [{ deps, at }, account] of [
    [depsAt(), ADA],
    [depsAt(ON), ZED],
  ] as const) {
    const { roomId, owner, agentId, callId } = await callOf(deps, account);
    if (deps.billing === undefined) await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
    await agentsEnter(deps, owner, callId);
    at.now = minute(30).getTime();
    expect(await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [session(agentId, 29)] })).toEqual({
      ok: true,
      value: { leave: false },
    });
    expect(await joinCallAsBridge(deps, callId)).toMatchObject({ ok: true, value: { agents: [{ name: "Atlas" }] } });
    const lines = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
    expect(lines.filter((event) => event.type === "call.agents_idle")).toEqual([]);
  }
});

// fails if: an agent that never came in (the bridge late to connect) is taken out of the call, or the silence of an
// agent that came in late counts from the call's start instead of its entry
it("an agent still joining is never taken out, and the silence counts from its entry", async () => {
  const { deps, at } = depsAt(ON);
  const { owner, roomId, agentId, callId } = await callOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
  const report = () => receiveCallUsage(deps, { callId, reporter: "bridge", windows: [] });

  at.now = minute(15).getTime();
  expect(await report()).toEqual({ ok: true, value: { leave: false } });
  expect(await joinCallAsBridge(deps, callId)).toMatchObject({ ok: true, value: { agents: [{ name: "Atlas" }] } });
  await agentsEnter(deps, owner, callId);

  at.now = minute(24).getTime();
  expect(await receiveCallUsage(deps, { callId, reporter: "bridge", windows: [session(agentId, 23)] })).toEqual({
    ok: true,
    value: { leave: false },
  });
  at.now = minute(25).getTime();
  expect(await report()).toEqual({ ok: true, value: { leave: true } });
  const lines = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(lines.filter((event) => event.type === "call.agents_idle")).toHaveLength(1);
});
