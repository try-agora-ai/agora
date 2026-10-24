import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { OutputCheckerError } from "../../ports/output-checker.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeOutputChecker } from "../../testing/fakes/output-checker.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { insertGateEntry, insertOutputCheckEntry } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { checkRunReply } from "./check-run-reply.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { getWorkspaceRun } from "./get-workspace-run.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #311: what the Room Output Gate and the Output Checker decided about each run, in the Owner's Runs (epic #3, P11):
// read from the log of audit by the run, never with the text of the request or of the reply.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const canary = "quokkacanary";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** Test deps whose clock the test moves. */
function depsAt(iso: string) {
  let now = new Date(iso);
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, at: (next: string) => (now = new Date(next)) };
}

/** The Room of `account`'s new workspace, with Atlas and a request carrying the canary. */
const acmeRoom = (deps: TestDeps, account = ada) => roomWithAgent(deps, account, `@Atlas ${canary} sum it up`);

/** A run of Atlas in the Room, working. */
async function workingRun(deps: TestDeps, room: Awaited<ReturnType<typeof acmeRoom>>, triggerSeq = room.requestSeq) {
  const [queued] = await queueRuns(deps, room.owner, { roomId: room.roomId, triggerSeq, agentIds: [room.agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, room.owner, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return queued.runId;
}

const redo = (deps: TestDeps, owner: AuthContext, runId: string, count: number, reason: "permissions_changed") =>
  beginGeneration(deps, owner, { runId, redo: { count, reason } });

async function post(deps: TestDeps, owner: AuthContext, runId: string) {
  const posted = await postRunReply(deps, owner, { runId, text: `It ships Friday, ${canary}.` });
  if (!posted.ok) throw new Error(posted.error.code);
}

async function check(deps: TestDeps, owner: AuthContext, runId: string, checker: FakeOutputChecker) {
  const input = { runId, text: `It ships Friday, ${canary}.`, sources: [], timeoutMs: 1_000, lastAttempt: true };
  const checked = await checkRunReply({ ...deps, outputChecker: checker }, owner, input);
  if (!checked.ok) throw new Error(checked.error.code);
}

/**
 * Five runs of Acme, oldest first: released and not flagged; redone twice, released and flagged; redone twice and
 * held; released with the checker failing; still working.
 */
async function fiveRuns(deps: TestDeps, at: (iso: string) => void) {
  const room = await acmeRoom(deps);
  const { owner } = room;
  at("2026-03-01T10:00:00.000Z");
  const released = await workingRun(deps, room);
  await post(deps, owner, released);
  await check(deps, owner, released, new FakeOutputChecker().willReturn({ verdict: "supported", score: 0.04 }));
  at("2026-03-01T11:00:00.000Z");
  const redone = await workingRun(deps, room, room.requestSeq + 1);
  await redo(deps, owner, redone, 1, "permissions_changed");
  await redo(deps, owner, redone, 2, "permissions_changed");
  await post(deps, owner, redone);
  await check(deps, owner, redone, new FakeOutputChecker().willReturn({ verdict: "unsupported", score: 0.91 }));
  at("2026-03-01T12:00:00.000Z");
  const held = await workingRun(deps, room, room.requestSeq + 2);
  await redo(deps, owner, held, 1, "permissions_changed");
  await redo(deps, owner, held, 2, "permissions_changed");
  await endRunWithoutReply(deps, owner, { runId: held, outcome: "permissions_changed" });
  at("2026-03-01T13:00:00.000Z");
  const failedCheck = await workingRun(deps, room, room.requestSeq + 3);
  await post(deps, owner, failedCheck);
  await check(deps, owner, failedCheck, new FakeOutputChecker().willFail(new OutputCheckerError("status 503")));
  at("2026-03-01T14:00:00.000Z");
  const working = await workingRun(deps, room, room.requestSeq + 4);
  return { room, owner, released, redone, held, failedCheck, working };
}

async function listed(deps: TestDeps, auth: AuthContext, query: Parameters<typeof listWorkspaceRuns>[2]) {
  const page = await listWorkspaceRuns(deps, auth, query);
  if (!page.ok) throw new Error(page.error.code);
  return page.value;
}

// fails if: a run shows a decision the gate did not take, counts its redos wrong, shows one before the gate decided,
// or the checker's verdict is missing or another run's
it("each run of the Owner's Runs shows the gate's decision with its redos and the checker's verdict", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const runs = await fiveRuns(deps, at);

  const page = await listed(deps, runs.owner, { limit: 10 });

  expect(page.runs.map((run) => [run.id, run.gate, run.checker])).toEqual([
    [runs.working, null, null],
    [runs.failedCheck, { decision: "released", redoCount: 0 }, "failed"],
    [runs.held, { decision: "held", redoCount: 2 }, null],
    [runs.redone, { decision: "redone", redoCount: 2 }, "flagged"],
    [runs.released, { decision: "released", redoCount: 0 }, "passed"],
  ]);
});

// fails if: a filter lets through a run it should not, misses one, or the total counts the runs it filtered out
it("the filter Held or redone brings only those runs, and Flagged only the flagged ones, with their total", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const runs = await fiveRuns(deps, at);

  const heldOrRedone = await listed(deps, runs.owner, { limit: 10, decision: "held_or_redone" });
  const flagged = await listed(deps, runs.owner, { limit: 10, decision: "flagged" });

  expect(heldOrRedone.runs.map((run) => run.id)).toEqual([runs.held, runs.redone]);
  expect(heldOrRedone.total.count).toBe(2);
  expect(flagged.runs.map((run) => run.id)).toEqual([runs.redone]);
  expect(flagged.total.count).toBe(1);
});

// fails if: the detail misses a decision, puts them out of order or without their time and reason, or misses the
// checker's score and time
it("a run's detail has the gate's decisions in order, with time and reason, and the checker's score", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const room = await acmeRoom(deps);
  const runId = await workingRun(deps, room);
  at("2026-03-01T10:00:11.000Z");
  await redo(deps, room.owner, runId, 1, "permissions_changed");
  at("2026-03-01T10:00:19.000Z");
  await beginGeneration(deps, room.owner, { runId, redo: { count: 2, reason: "citation_outside_room" } });
  at("2026-03-01T10:00:26.000Z");
  await post(deps, room.owner, runId);
  at("2026-03-01T10:00:28.000Z");
  await check(deps, room.owner, runId, new FakeOutputChecker().willReturn({ verdict: "unsupported", score: 0.91 }));

  const detail = await getWorkspaceRun(deps, room.owner, { runId });

  if (!detail.ok) throw new Error(detail.error.code);
  expect(detail.value.run).toMatchObject({ id: runId, gate: { decision: "redone", redoCount: 2 }, checker: "flagged" });
  expect(detail.value.gate).toEqual([
    {
      type: "gate.redone",
      redoCount: 1,
      reason: "permissions_changed",
      createdAt: new Date("2026-03-01T10:00:11.000Z"),
    },
    {
      type: "gate.redone",
      redoCount: 2,
      reason: "citation_outside_room",
      createdAt: new Date("2026-03-01T10:00:19.000Z"),
    },
    { type: "gate.released", redoCount: null, reason: null, createdAt: new Date("2026-03-01T10:00:26.000Z") },
  ]);
  expect(detail.value.checker).toEqual({
    type: "output_check.flagged",
    score: 0.91,
    latencyMs: 0,
    reason: null,
    createdAt: new Date("2026-03-01T10:00:28.000Z"),
  });
  expect(JSON.stringify(detail.value)).not.toContain(canary);
});

// fails if: a member of the workspace, or an Owner of another one, reads a run's detail, or learns that it exists
it("a member of the workspace and an Owner of another one do not find a run's detail", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const room = await acmeRoom(deps);
  const runId = await workingRun(deps, room);
  await post(deps, room.owner, runId);
  const beaAuth = (await personIn(deps, room.owner.workspaceId, bea, "member")).auth;
  const globex = await acmeRoom(deps, linus);

  expect(await getWorkspaceRun(deps, beaAuth, { runId })).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect(await getWorkspaceRun(deps, globex.owner, { runId })).toEqual({
    ok: false,
    error: { code: "run_not_found" },
  });
  expect((await getWorkspaceRun(deps, room.owner, { runId })).ok).toBe(true);
});

// fails if: an Owner's list counts or shows the gate's or the checker's entries of another workspace's run
it("the decisions and the filters of one workspace never see another workspace's runs", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  await fiveRuns(deps, at);
  const globex = await acmeRoom(deps, linus);
  const globexRun = await workingRun(deps, globex);
  await post(deps, globex.owner, globexRun);

  const all = await listed(deps, globex.owner, { limit: 10 });
  const flagged = await listed(deps, globex.owner, { limit: 10, decision: "flagged" });

  expect(all.runs.map((run) => [run.id, run.gate, run.checker])).toEqual([
    [globexRun, { decision: "released", redoCount: 0 }, null],
  ]);
  expect(flagged.runs).toEqual([]);
  expect(flagged.total.count).toBe(0);
});

// fails if: the gate's or the checker's entries are matched to a run by its id alone, so that another workspace's
// entries carrying the same run id show in the run, its filters or its detail
it("another workspace's entries with the same run id never show in the run, its filters or its detail", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const room = await acmeRoom(deps);
  const runId = await workingRun(deps, room);
  const globex = await acmeRoom(deps, linus);
  const createdAt = deps.clock.now();
  const ofAcmeRun = () => ({ id: uuidv7(createdAt), roomId: globex.roomId, runId, createdAt });
  await insertGateEntry(deps.db, globex.owner, {
    ...ofAcmeRun(),
    type: "gate.redone",
    redoCount: 1,
    reason: "permissions_changed",
  });
  await insertGateEntry(deps.db, globex.owner, {
    ...ofAcmeRun(),
    type: "gate.held",
    redoCount: null,
    reason: "permissions_changed",
  });
  await insertOutputCheckEntry(deps.db, globex.owner, {
    ...ofAcmeRun(),
    type: "output_check.flagged",
    score: 0.97,
    latencyMs: 40,
    reason: null,
  });

  const all = await listed(deps, room.owner, { limit: 10 });
  const heldOrRedone = await listed(deps, room.owner, { limit: 10, decision: "held_or_redone" });
  const flagged = await listed(deps, room.owner, { limit: 10, decision: "flagged" });
  const detail = await getWorkspaceRun(deps, room.owner, { runId });

  expect(all.runs.map((run) => [run.id, run.gate, run.checker])).toEqual([[runId, null, null]]);
  expect([heldOrRedone.total.count, flagged.total.count]).toEqual([0, 0]);
  if (!detail.ok) throw new Error(detail.error.code);
  expect([detail.value.run.gate, detail.value.run.checker, detail.value.gate, detail.value.checker]).toEqual([
    null,
    null,
    [],
    null,
  ]);
});
