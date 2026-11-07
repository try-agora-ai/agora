import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { createCollection, entryAccess, grantAccess } from "../library/index.ts";
import { addRoomMember, createRoom } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { getWorkspaceUsage } from "./workspace-usage.ts";

// #949: Manage → Usage, what the workspace's runs of a month cost, by agent, by person and by day.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// São Paulo keeps UTC-3 all year, so a month there starts at 03:00 UTC.
const MARCH = {
  from: new Date("2026-03-01T03:00:00.000Z"),
  to: new Date("2026-04-01T03:00:00.000Z"),
  timeZone: "America/Sao_Paulo",
};

/** Test deps whose clock the test moves. */
function depsAt(iso: string) {
  let now = new Date(iso);
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, at: (next: string) => (now = new Date(next)) };
}

type TestDeps = ReturnType<typeof makeTestDeps>;

/** Runs of `agentIds` asked for by `auth` at seq `triggerSeq`, each having spent `costMicroUsd`. */
async function spentRuns(
  deps: TestDeps,
  auth: AuthContext,
  input: { roomId: string; agentIds: string[]; triggerSeq: number },
  costMicroUsd: number,
): Promise<void> {
  const runs = await queueRuns(deps, auth, input);
  if (runs.length !== input.agentIds.length) throw new Error("not every run was queued");
  // What a run spent is written by the worker as it works; the test writes it directly.
  await deps.db.$client.query("update run set cost_micro_usd = $1 where id = any($2::uuid[])", [
    costMicroUsd,
    runs.map((run) => run.runId),
  ]);
}

async function usage(deps: TestDeps, auth: AuthContext) {
  const result = await getWorkspaceUsage(deps, auth, MARCH);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

// fails if: a run before or after the month counts, a day is cut at UTC midnight instead of the person's, the
// agents or people are not ordered by what they spent, or another workspace's runs count
it("an Owner sees the month's spend, its runs, the agents and people who spent the most, and each day", async () => {
  const { deps, at } = depsAt("2026-03-01T02:00:00.000Z");
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const echo = await createAgent(deps, owner, { ...ATLAS, name: "Echo" });
  if (!echo.ok) throw new Error(echo.error.code);
  const launch = await createRoom(deps, owner, { name: "Launch" });
  if (!launch.ok) throw new Error(launch.error.code);
  const beaAuth = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const added = await addRoomMember(
    deps,
    owner,
    { roomId: launch.value.id, eventId: randomUUID(), userId: beaAuth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const globex = await roomWithAgent(deps, linus);

  at("2026-03-01T02:00:00.000Z");
  await spentRuns(deps, owner, { roomId, agentIds: [agentId], triggerSeq: 1 }, 999);
  at("2026-03-01T10:00:00.000Z");
  await spentRuns(deps, owner, { roomId, agentIds: [agentId], triggerSeq: 2 }, 100_000);
  await spentRuns(deps, globex.owner, { ...globex, agentIds: [globex.agentId], triggerSeq: 1 }, 5_000_000);
  at("2026-03-02T02:30:00.000Z");
  await spentRuns(deps, beaAuth, { roomId: launch.value.id, agentIds: [agentId], triggerSeq: 1 }, 50_000);
  at("2026-03-02T10:00:00.000Z");
  await spentRuns(deps, owner, { roomId, agentIds: [echo.value.id], triggerSeq: 3 }, 300_000);
  at("2026-04-01T03:00:00.000Z");
  await spentRuns(deps, owner, { roomId, agentIds: [agentId], triggerSeq: 4 }, 777);

  expect(await usage(deps, owner)).toEqual({
    total: { count: 3, costMicroUsd: 450_000 },
    agents: [
      { agentId: echo.value.id, agentName: "Echo", count: 1, costMicroUsd: 300_000 },
      { agentId, agentName: "Atlas", count: 2, costMicroUsd: 150_000 },
    ],
    people: [
      { userId: owner.userId, name: "Ada", count: 2, costMicroUsd: 400_000 },
      { userId: beaAuth.userId, name: "Bea", count: 1, costMicroUsd: 50_000 },
    ],
    days: [
      { day: "2026-03-01", count: 2, costMicroUsd: 150_000 },
      { day: "2026-03-02", count: 1, costMicroUsd: 300_000 },
    ],
  });
  expect((await usage(deps, globex.owner)).total).toEqual({ count: 1, costMicroUsd: 5_000_000 });
});

// fails if: more than five agents are listed, or the five are not the ones that spent the most
it("only the five agents that spent the most are listed", async () => {
  const { deps } = depsAt("2026-03-10T12:00:00.000Z");
  const { owner, roomId } = await roomWithAgent(deps, ada);
  const ids: string[] = [];
  for (const name of ["A1", "A2", "A3", "A4", "A5", "A6"]) {
    const created = await createAgent(deps, owner, { ...ATLAS, name });
    if (!created.ok) throw new Error(created.error.code);
    ids.push(created.value.id);
  }
  for (const [index, id] of ids.entries()) {
    await spentRuns(deps, owner, { roomId, agentIds: [id], triggerSeq: 1 }, (index + 1) * 1_000);
  }

  const { agents, total } = await usage(deps, owner);

  expect(agents.map((agent) => agent.agentName)).toEqual(["A6", "A5", "A4", "A3", "A2"]);
  expect(total).toEqual({ count: 6, costMicroUsd: 21_000 });
});

// fails if: a member of the workspace reads what its runs cost and who spent it
it("a member of the workspace is refused the usage", async () => {
  const { deps } = depsAt("2026-03-10T12:00:00.000Z");
  const { owner } = await roomWithAgent(deps, ada);
  const beaAuth = (await personIn(deps, owner.workspaceId, bea, "member")).auth;

  expect(await getWorkspaceUsage(deps, beaAuth, MARCH)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: Usage names, to a Manager, an agent they would not see outside the Rooms (ADR-0106, ADR-0107), or hides
// from them one they see, or from the Owner, who sees every agent
it("Usage names to a Manager only the agents they see, and to the Owner all of them", async () => {
  const { deps, at } = depsAt("2026-03-10T12:00:00.000Z");
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const manager = (await personIn(deps, owner.workspaceId, bea, "manager")).auth;
  await spentRuns(deps, owner, { roomId, agentIds: [agentId], triggerSeq: 1 }, 1_000);
  at("2026-03-11T12:00:00.000Z");
  const people = await createCollection(deps, owner, { name: "People", items: [] });
  if (!people.ok) throw new Error(people.error.code);
  const edited = await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [people.value.id] });
  if (!edited.ok) throw new Error(edited.error.code);
  const names = async (auth: AuthContext) => (await usage(deps, auth)).agents.map((agent) => agent.agentName);

  expect(await names(owner)).toEqual(["Atlas"]);
  expect(await names(manager)).toEqual(["Hidden agent"]);
  const granted = await grantAccess(deps, owner, { collectionId: people.value.id, userId: manager.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  expect(await names(manager)).toEqual(["Atlas"]);
});
