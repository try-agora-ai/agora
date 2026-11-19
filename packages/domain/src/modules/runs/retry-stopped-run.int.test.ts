import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { archiveAgent } from "../agents/index.ts";
import { listRoomEvents, postMessage, removeRoomAgent } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { dismissRun } from "./dismiss-run.ts";
import { endStoppedRun } from "./end-stopped-run.ts";
import { listRunsNeedingAttention } from "./list-runs-needing-attention.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { queueRuns } from "./queue-runs.ts";
import { retryRun } from "./retry-run.ts";
import { stopRun } from "./stop-run.ts";

// #1158 (ADR-0071, amended): a run a person stopped, or removed from the queue, offers "Try again" as one that failed
// (#233): a new run for the same message, by the same people, once; the stopped run and its events stay as they were.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/**
 * Ada's Room with Atlas and Bea and Cid as members; Bea asked Atlas, and Cid, who did not ask, stopped her run while it
 * worked or, with `queued`, removed it from the queue before it started.
 */
async function beaRunStopped(deps: TestDeps, { queued = false } = {}) {
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const beaAuth = await memberOfRoom(deps, owner, roomId, bea);
  const cidAuth = await memberOfRoom(deps, owner, roomId, cid);
  const text = "@Atlas sum it up";
  const asked = await postMessage(deps, beaAuth, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!asked.ok) throw new Error(asked.error.code);
  const triggerSeq = asked.value.event.seq;
  const [run] = await queueRuns(deps, beaAuth, { roomId, triggerSeq, agentIds: [agentId] });
  const runId = run?.runId ?? "";
  if (!queued) await changeRunState(deps, beaAuth, { runId, status: "working" });
  const stopped = await stopRun(deps, cidAuth, { roomId, runId, eventId: randomUUID() });
  if (!stopped.ok) throw new Error(stopped.error.code);
  if (!queued) {
    const ended = await endStoppedRun(deps, owner, { runId });
    if (!ended.ok) throw new Error(ended.error.code);
  }
  deps.runLauncher.launched.length = 0;
  return { owner, bea: beaAuth, cid: cidAuth, roomId, agentId, runId, triggerSeq };
}

async function runsOf(deps: TestDeps, owner: AuthContext) {
  const page = await listWorkspaceRuns(deps, owner, { limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.runs
    .toSorted((a, b) => Number(a.retryOf !== null) - Number(b.retryOf !== null))
    .map((run) => ({ id: run.id, status: run.status, outcome: run.outcome, retryOf: run.retryOf }));
}

async function eventsOf(deps: TestDeps, reader: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
}

async function offered(deps: TestDeps, reader: AuthContext, roomId: string) {
  const listed = await listRunsNeedingAttention(deps, reader, { roomId });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.map((run) => ({
    runId: run.runId,
    status: run.status,
    reason: "reason" in run ? run.reason : undefined,
    canRetry: run.canRetry,
    canDismiss: run.canDismiss,
  }));
}

// fails if: a stopped run offers no Try again, or Try again does not launch a new run for the same message, or it
// rewrites the stopped run or any event of the log
it.each([
  { name: "stopped while it worked", queued: false, outcome: "stopped" },
  { name: "removed from the queue", queued: true, outcome: "removed_from_queue" },
])(
  "a run $name is tried again: a new run for the same message, and the stop stays as it was",
  async ({ queued, outcome }) => {
    const deps = makeTestDeps();
    const { owner, bea: beaAuth, roomId, agentId, runId, triggerSeq } = await beaRunStopped(deps, { queued });
    const before = await eventsOf(deps, owner, roomId);
    const offeredBefore = await offered(deps, beaAuth, roomId);

    const retried = await retryRun(deps, beaAuth, { roomId, runId });

    if (!retried.ok) throw new Error(retried.error.code);
    const retryId = retried.value.runId;
    expect(offeredBefore).toEqual([{ runId, status: "cancelled", reason: outcome, canRetry: true, canDismiss: false }]);
    expect(await runsOf(deps, owner)).toEqual([
      { id: runId, status: "cancelled", outcome, retryOf: null },
      { id: retryId, status: "queued", outcome: null, retryOf: runId },
    ]);
    const after = await eventsOf(deps, owner, roomId);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length).map((event) => event.type === "run.state_changed" && event.payload)).toEqual([
      { runId: retryId, agentId, status: "queued", triggerSeq, retryOf: runId },
    ]);
    expect(deps.runLauncher.launched.map((request) => request.runId)).toEqual([retryId]);
    expect(await offered(deps, beaAuth, roomId)).toEqual([]);
  },
);

// fails if: two clicks on a stopped run launch two runs: it has no line to dismiss, so nothing but the derived event
// id keeps the second click from launching another
it("five simultaneous clicks of who asked and of an admin launch one run", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, runId } = await beaRunStopped(deps);

  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) => retryRun(deps, i % 2 === 0 ? beaAuth : owner, { roomId, runId })),
  );

  const ids = results.map((result) => (result.ok ? result.value.runId : result.error.code));
  expect(new Set(ids).size).toBe(1);
  expect(results.filter((result) => result.ok && result.value.retried)).toHaveLength(1);
  expect((await runsOf(deps, owner)).map((run) => run.retryOf)).toEqual([null, runId]);
});

// fails if: the rule of who may try again differs from a failed run's (#233): who stopped it without having asked, or
// an Owner who only reads the Room, launches it again; or an admin of the Room cannot
it("who stopped it without asking, and an Owner who only reads the Room, cannot try again; an admin can", async () => {
  const deps = makeTestDeps();
  const { owner, cid: cidAuth, roomId, runId } = await beaRunStopped(deps);
  const { auth: olgaAuth } = await personIn(deps, owner.workspaceId, olga, "owner");

  const byCid = await retryRun(deps, cidAuth, { roomId, runId });
  const byOlga = await retryRun(deps, olgaAuth, { roomId, runId });
  const cidOffered = await offered(deps, cidAuth, roomId);
  const byAda = await retryRun(deps, owner, { roomId, runId });

  expect(byCid).toEqual({ ok: false, error: { code: "cannot_retry_run" } });
  expect(byOlga).toEqual({ ok: false, error: { code: "cannot_retry_run" } });
  expect(cidOffered).toEqual([{ runId, status: "cancelled", reason: "stopped", canRetry: false, canDismiss: false }]);
  expect(byAda).toMatchObject({ ok: true, value: { retried: true } });
});

// fails if: a stopped run gains Dismiss, which ADR-0071 leaves out: it has no line of its own
it("a stopped run still cannot be dismissed", async () => {
  const deps = makeTestDeps();
  const { bea: beaAuth, roomId, runId } = await beaRunStopped(deps);

  const refused = await dismissRun(deps, beaAuth, { roomId, runId, eventId: randomUUID() });

  expect(refused).toEqual({ ok: false, error: { code: "run_not_dismissable" } });
});

// fails if: a person of another workspace learns that the Room or the stopped run exists, or launches it
it("a person of another workspace finds neither the Room nor the stopped run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await beaRunStopped(deps);
  const { auth: outsider } = await ownerOfNewWorkspace(deps, linus, "Globex");

  const refused = await retryRun(deps, outsider, { roomId, runId });

  expect(refused).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await runsOf(deps, owner)).toHaveLength(1);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: the Room offers Try again on a stopped run whose agent left the Room or was archived since, which the
// retry then refuses with run_not_retryable (#1158 review: the list and the retry decide alike)
it.each([
  { name: "left the Room", archived: false },
  { name: "was archived", archived: true },
])("a stopped run whose agent $name offers no Try again, and is refused", async ({ archived }) => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, agentId, runId } = await beaRunStopped(deps);
  const changed = archived
    ? await archiveAgent(deps, owner, agentId)
    : await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!changed.ok) throw new Error(changed.error.code);

  const listedNow = await offered(deps, beaAuth, roomId);
  const refused = await retryRun(deps, beaAuth, { roomId, runId });

  expect(listedNow).toEqual([{ runId, status: "cancelled", reason: "stopped", canRetry: false, canDismiss: false }]);
  expect(refused).toEqual({ ok: false, error: { code: "run_not_retryable" } });
});
