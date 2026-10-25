import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { addRoomAgent, listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// #383 (P1 of epic #4): a person's message calls at most 3 agents, and an agent takes at most 5 requests waiting in
// the Room; past either, the whole message is refused and nothing is written. The caps are makeTestDeps' defaults,
// the configuration's.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

/** Ada's Room with Atlas and `others` more agents, each named after its place. */
async function roomWithAgents(deps: TestDeps, others: number, person = ada) {
  const { owner, roomId, agentId } = await roomWithAgent(deps, person);
  const agentIds = [agentId];
  for (let n = 1; n <= others; n += 1) {
    const created = await createAgent(deps, owner, { ...ATLAS, name: `Helper ${n}` });
    if (!created.ok) throw new Error(created.error.code);
    const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: created.value.id });
    if (!added.ok) throw new Error(added.error.code);
    agentIds.push(created.value.id);
  }
  return { owner, roomId, agentIds };
}

/** A message of `auth` in the Room mentioning `agentIds`. */
const ask = (deps: TestDeps, auth: AuthContext, roomId: string, agentIds: string[]) =>
  postMessageAndRequestRuns(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: "sum it up",
    mentions: agentIds.map((id) => ({ type: "agent" as const, id })),
  });

/** The messages and the run states in the Room's log, as their types, in its order. */
async function logTypes(deps: TestDeps, reader: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" || event.type === "run.state_changed" ? [event.type] : [],
  );
}

// fails if: a message mentioning four agents is stored, or asks any of them for a run
it("a message mentioning four agents is refused with too_many_agents, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds } = await roomWithAgents(deps, 3);
  const before = await logTypes(deps, owner, roomId);

  const posted = await ask(deps, owner, roomId, agentIds);

  expect(posted).toEqual({ ok: false, error: { code: "too_many_agents" } });
  expect(await logTypes(deps, owner, roomId)).toEqual(before);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: three agents in one message are refused
it("a message mentioning three agents asks each of them for a run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds } = await roomWithAgents(deps, 2);

  const posted = await ask(deps, owner, roomId, agentIds);

  expect(posted.ok).toBe(true);
  expect(deps.runLauncher.launched.map((run) => run.agentId)).toEqual(agentIds);
});

// fails if: a sixth request waiting for the same agent in the Room is taken, or the refusal writes part of the message
it("with five requests waiting for an agent, a sixth is refused with agent_queue_full and nothing is written", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds } = await roomWithAgents(deps, 1);
  const [atlas = "", helper = ""] = agentIds;
  for (let n = 0; n < 5; n += 1) {
    const queued = await ask(deps, owner, roomId, [atlas]);
    if (!queued.ok) throw new Error(queued.error.code);
  }
  const before = await logTypes(deps, owner, roomId);

  // The helper is free, but the message asks Atlas too: it is refused whole.
  const posted = await ask(deps, owner, roomId, [helper, atlas]);

  expect(posted).toEqual({ ok: false, error: { code: "agent_queue_full", agentId: atlas } });
  expect(await logTypes(deps, owner, roomId)).toEqual(before);
  expect(deps.runLauncher.launched).toHaveLength(5);
  // ADR-0014: ids and the reason, never the text.
  const refused = deps.logger.lines.filter((line) => line.msg === "room message refused");
  expect(refused).toEqual([expect.objectContaining({ reason: "agent_queue_full", agentId: `agent_${atlas}` })]);
  expect(JSON.stringify(refused)).not.toContain("sum it up");
});

// fails if: a run that started working still counts as waiting, so an agent that works through its queue refuses a
// message it has room for
it("a run that started working leaves its place in the agent's queue", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds } = await roomWithAgents(deps, 0);
  const [atlas = ""] = agentIds;
  for (let n = 0; n < 5; n += 1) await ask(deps, owner, roomId, [atlas]);
  const [first] = deps.runLauncher.launched;
  const moved = await changeRunState(deps, owner, { runId: first?.runId ?? "", status: "working" });
  if (!moved.ok) throw new Error(moved.error.code);

  const posted = await ask(deps, owner, roomId, [atlas]);

  expect(posted.ok).toBe(true);
});

// fails if: two messages at once both take an agent's last waiting place: the count is not read under the Room's lock
it("two messages at once for an agent with one place left: one is taken, the other refused", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds } = await roomWithAgents(deps, 0);
  const [atlas = ""] = agentIds;
  for (let n = 0; n < 4; n += 1) await ask(deps, owner, roomId, [atlas]);

  const both = await Promise.all([ask(deps, owner, roomId, [atlas]), ask(deps, owner, roomId, [atlas])]);

  expect(both.map((posted) => (posted.ok ? "ok" : posted.error.code)).sort()).toEqual(["agent_queue_full", "ok"]);
  expect(deps.runLauncher.launched).toHaveLength(5);
});

// fails if: the requests waiting in a Room of one workspace count against an agent of another workspace
it("the requests waiting in another workspace's Room do not count", async () => {
  const deps = makeTestDeps();
  const acme = await roomWithAgents(deps, 0);
  const globex = await roomWithAgents(deps, 0, bea);
  for (let n = 0; n < 5; n += 1) await ask(deps, acme.owner, acme.roomId, acme.agentIds);

  const posted = await ask(deps, globex.owner, globex.roomId, globex.agentIds);

  expect(posted.ok).toBe(true);
  expect((await ask(deps, acme.owner, acme.roomId, acme.agentIds)).ok).toBe(false);
});
