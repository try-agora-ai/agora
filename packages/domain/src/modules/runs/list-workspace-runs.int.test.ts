import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember, createConversation, createRoom } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { getWorkspaceRun } from "./get-workspace-run.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { queueRuns } from "./queue-runs.ts";

// #22: the Owner's Runs, in Manage: the workspace's runs with what each spent, filtered, in pages, with a total.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** Test deps whose clock the test moves. */
function depsAt(iso: string) {
  let now = new Date(iso);
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, at: (next: string) => (now = new Date(next)) };
}

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A run of `agentId` in `roomId` asked for by `auth` at seq `triggerSeq`, ended with `outcome`. */
async function endedRun(
  deps: TestDeps,
  auth: AuthContext,
  input: { roomId: string; agentId: string; triggerSeq: number; outcome: "agent_not_in_room" | "model_refused" },
): Promise<string> {
  const [run] = await queueRuns(deps, auth, { ...input, agentIds: [input.agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, auth, { runId: run.runId, status: "working" });
  const ended = await endRunWithoutReply(deps, auth, { runId: run.runId, outcome: input.outcome });
  if (!ended.ok) throw new Error(ended.error.code);
  return run.runId;
}

async function listed(deps: TestDeps, auth: AuthContext, query: Parameters<typeof listWorkspaceRuns>[2]) {
  const page = await listWorkspaceRuns(deps, auth, query);
  if (!page.ok) throw new Error(page.error.code);
  return page.value;
}

// fails if: the list is not newest first, misses a name, a filter lets another run through, a page repeats or skips
// a run, or the total is of the page instead of the period
it("an Owner lists the workspace's runs newest first, filtered and in pages, with the total of the period", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const echo = await createAgent(deps, owner, { ...ATLAS, name: "Echo" });
  if (!echo.ok) throw new Error(echo.error.code);
  const launch = await createRoom(deps, owner, { name: "Launch" });
  if (!launch.ok) throw new Error(launch.error.code);
  const beaAuth = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const added = await addRoomMember(
    deps,
    owner,
    {
      roomId: launch.value.id,
      eventId: randomUUID(),
      userId: beaAuth.userId,
    },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);

  at("2026-03-01T10:00:00.000Z");
  const first = await endedRun(deps, owner, { roomId, agentId, triggerSeq: 1, outcome: "agent_not_in_room" });
  at("2026-03-02T10:00:00.000Z");
  const second = await endedRun(deps, beaAuth, {
    roomId: launch.value.id,
    agentId,
    triggerSeq: 1,
    outcome: "model_refused",
  });
  at("2026-03-03T10:00:00.000Z");
  const third = await endedRun(deps, owner, {
    roomId,
    agentId: echo.value.id,
    triggerSeq: 2,
    outcome: "agent_not_in_room",
  });
  at("2026-03-03T10:00:05.000Z");

  const all = await listed(deps, owner, { limit: 10 });
  expect(all.runs.map((run) => run.id)).toEqual([third, second, first]);
  expect(all.runs[1]).toMatchObject({
    roomName: "Launch",
    agentName: "Atlas",
    model: "test-small",
    requesterName: "Bea",
    status: "failed",
    outcome: "model_refused",
    durationMs: 0,
  });
  expect(all.total).toEqual({ count: 3, costMicroUsd: 0 });

  const firstPage = await listed(deps, owner, { limit: 2 });
  expect(firstPage.runs.map((run) => run.id)).toEqual([third, second]);
  expect(firstPage.total.count).toBe(3);
  const secondPage = await listed(deps, owner, { limit: 2, before: firstPage.next ?? undefined });
  expect(secondPage.runs.map((run) => run.id)).toEqual([first]);
  expect(secondPage.next).toBeNull();

  const ids = async (query: Parameters<typeof listWorkspaceRuns>[2]) =>
    (await listed(deps, owner, query)).runs.map((run) => run.id);
  expect(await ids({ limit: 10, status: "failed" })).toEqual([second]);
  expect(await ids({ limit: 10, roomId })).toEqual([third, first]);
  expect(await ids({ limit: 10, agentId: echo.value.id })).toEqual([third]);
  expect(
    await ids({ limit: 10, from: new Date("2026-03-02T00:00:00.000Z"), to: new Date("2026-03-03T00:00:00.000Z") }),
  ).toEqual([second]);
  expect((await listed(deps, owner, { limit: 1, from: new Date("2026-03-02T00:00:00.000Z") })).total.count).toBe(2);
});

// fails if: the duration is not from when the run was asked for to its end, or a run still open has one
it("a run's duration goes from when it was asked for to when it ended, its wait in the queue included", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [ended] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const endedId = ended?.runId ?? "";
  at("2026-03-01T10:00:02.000Z");
  await changeRunState(deps, owner, { runId: endedId, status: "working" });
  at("2026-03-01T10:00:07.250Z");
  const result = await endRunWithoutReply(deps, owner, { runId: endedId, outcome: "model_refused" });
  if (!result.ok) throw new Error(result.error.code);
  const [open] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq + 1, agentIds: [agentId] });

  const { runs } = await listed(deps, owner, { limit: 10 });

  expect(runs.map((run) => [run.id, run.durationMs])).toEqual([
    [open?.runId, null],
    [endedId, 7250],
  ]);
});

// fails if: a member of the workspace reads its runs, what they cost and who asked for them
it("a member of the workspace is refused the runs", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  await endedRun(deps, owner, { roomId, agentId, triggerSeq: 1, outcome: "agent_not_in_room" });
  const beaAuth = (await personIn(deps, owner.workspaceId, bea, "member")).auth;

  expect(await listWorkspaceRuns(deps, beaAuth, { limit: 10 })).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: an Owner sees, or counts in the total, a run of another workspace
it("an Owner sees only the runs of their own workspace", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const acme = await roomWithAgent(deps, ada);
  const globex = await roomWithAgent(deps, linus);
  const acmeRun = await endedRun(deps, acme.owner, { ...acme, triggerSeq: 1, outcome: "agent_not_in_room" });
  await endedRun(deps, globex.owner, { ...globex, triggerSeq: 1, outcome: "agent_not_in_room" });

  const page = await listed(deps, acme.owner, { limit: 10 });

  expect(page.runs.map((run) => run.id)).toEqual([acmeRun]);
  expect(page.total.count).toBe(1);
});

// fails if: an Owner sees, opens or counts in the total a run of a person's personal conversation (ADR-0086)
it("an Owner never sees nor counts a run of someone's personal conversation", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const roomRun = await endedRun(deps, owner, { roomId, agentId, triggerSeq: 1, outcome: "agent_not_in_room" });
  const beaAuth = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const conversation = await createConversation(deps, beaAuth, { title: "Mine" });
  if (!conversation.ok) throw new Error(conversation.error.code);
  // No agent of the workspace enters a personal conversation; the run Metis will have there (#799) is written by hand.
  const personalRun = randomUUID();
  await deps.db.$client.query(
    `insert into run (id, workspace_id, room_id, agent_id, agent_version_id, trigger_seq, requested_by, status,
       created_at, cost_micro_usd)
     select $1, workspace_id, $2, id, current_version_id, 1, $3, 'queued', now(), 500 from agent where id = $4`,
    [personalRun, conversation.value.id, beaAuth.userId, agentId],
  );

  const page = await listed(deps, owner, { limit: 10 });
  expect(page.runs.map((run) => run.id)).toEqual([roomRun]);
  expect(page.total).toEqual({ count: 1, costMicroUsd: 0 });
  expect(await getWorkspaceRun(deps, owner, { runId: personalRun })).toEqual({
    ok: false,
    error: { code: "run_not_found" },
  });
  expect((await getWorkspaceRun(deps, owner, { runId: roomRun })).ok).toBe(true);
});

// fails if: a late attempt that Temporal gave up on lowers what the run spent, or the tokens of an attempt are lost
it("what a run spent only grows across attempts, and every attempt's tokens are added", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = run?.runId ?? "";
  await changeRunState(deps, owner, { runId, status: "working" });
  const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, costUsd: 0.01 };
  const runtime = new FakeAgentRuntime().willReply("late", usage).willReply("on time", usage);
  const attempt = (spent: { steps: number; activeMs: number; costMicroUsd: number }) =>
    generateRunReply({ ...deps, agentRuntime: runtime }, owner, {
      runId,
      contextTokens: 10_000,
      runWait: { pollMs: 2_000, maxMs: 600_000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
      spent,
      onSpent: () => undefined,
      unknownUsageCalls: 0,
      onProgress: () => undefined,
    });

  await attempt({ steps: 3, activeMs: 0, costMicroUsd: 30_000 });
  await attempt({ steps: 0, activeMs: 0, costMicroUsd: 0 });

  expect((await listed(deps, owner, { limit: 10 })).runs).toMatchObject([
    { id: runId, steps: 4, costMicroUsd: 40_000, inputTokens: 210, outputTokens: 20 },
  ]);
});
