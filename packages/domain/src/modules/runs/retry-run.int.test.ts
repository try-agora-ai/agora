import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { editAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  archiveRoom,
  createRoom,
  listRoomEvents,
  postMessage,
  removeRoomAgent,
} from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { dismissRun } from "./dismiss-run.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { listRunsNeedingAttention } from "./list-runs-needing-attention.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { queueRuns } from "./queue-runs.ts";
import { retryRun } from "./retry-run.ts";
import { retryEventId } from "./run-event-id.ts";

// #233: "Try again" on the line of a run that failed or stopped at a limit launches a new run for the same mention,
// once, whoever clicks and however many times; the new run keeps the id of the run it repeats.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

type Ending = "model_unavailable" | "timeout" | "step_limit" | "cost_limit" | "nothing_posted" | "agent_not_in_room";

/**
 * Ada's Room with Atlas, Bea and Cid as members; Bea asked Atlas, and her run ended with `ending`. The default Room,
 * or with `launch` a Room "Launch" of Ada's, which can be archived (#441).
 */
async function beaRunEnded(deps: TestDeps, ending: Ending, { launch = false } = {}) {
  const { owner, roomId: general, agentId } = await roomWithAgent(deps, ada);
  const roomId = launch ? await launchRoom(deps, owner, agentId) : general;
  const member = async (account: typeof bea) => {
    const person = await personIn(deps, owner.workspaceId, account, "member");
    const added = await addRoomMember(
      deps,
      owner,
      { roomId, eventId: randomUUID(), userId: person.auth.userId },
      entryAccess,
    );
    if (!added.ok) throw new Error(added.error.code);
    return person.auth;
  };
  const beaAuth = await member(bea);
  const cidAuth = await member(cid);
  const asked = await postMessage(deps, beaAuth, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, beaAuth, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  const runId = run?.runId ?? "";
  await changeRunState(deps, beaAuth, { runId, status: "working" });
  await endRunWithoutReply(deps, beaAuth, { runId, outcome: ending });
  deps.runLauncher.launched.length = 0;
  return { owner, bea: beaAuth, cid: cidAuth, roomId, agentId, runId, triggerSeq: asked.value.event.seq };
}

/** Ada's Room "Launch", with Atlas. */
async function launchRoom(deps: TestDeps, owner: AuthContext, agentId: string) {
  const created = await createRoom(deps, owner, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: created.value.id, eventId: randomUUID(), agentId });
  if (!added.ok) throw new Error(added.error.code);
  return created.value.id;
}

/**
 * The runs of the workspace as the Owner's Runs list them, the one a mention asked for first: the test clock may give
 * both the same time, and the list then orders them by id.
 */
async function runsOf(deps: TestDeps, owner: AuthContext) {
  const page = await listWorkspaceRuns(deps, owner, { limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.runs
    .toSorted((a, b) => Number(a.retryOf !== null) - Number(b.retryOf !== null))
    .map((run) => ({
      id: run.id,
      status: run.status,
      outcome: run.outcome,
      requestedBy: run.requestedBy,
      agentVersion: run.agentVersion,
      retryOf: run.retryOf,
      retriedBy: run.retriedBy,
    }));
}

/** The runs whose state the Room's log shows queued, with the run each one repeats. */
async function queuedInLog(deps: TestDeps, reader: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "run.state_changed" && event.payload.status === "queued"
      ? [{ runId: event.payload.runId, triggerSeq: event.payload.triggerSeq, retryOf: event.payload.retryOf }]
      : [],
  );
}

async function attention(deps: TestDeps, reader: AuthContext, roomId: string) {
  const listed = await listRunsNeedingAttention(deps, reader, { roomId });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.map((run) => run.runId);
}

// fails if: Try again does not launch a new run for the same message with the agent's version of now, the new run
// does not keep the run it repeats, or the line of the failed run stays in the Room
it("who asked tries again: a new run for the same message, with the agent's current version, and the line goes", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, agentId, runId, triggerSeq } = await beaRunEnded(deps, "model_unavailable");
  const edited = await editAgent(deps, owner, agentId, { ...ATLAS, instructions: "Answer in two sentences." });
  if (!edited.ok) throw new Error(edited.error.code);

  const retried = await retryRun(deps, beaAuth, { roomId, runId });

  if (!retried.ok) throw new Error(retried.error.code);
  const retryId = retried.value.runId;
  expect(retried.value.retried).toBe(true);
  expect(await runsOf(deps, owner)).toEqual([
    {
      id: runId,
      status: "failed",
      outcome: "model_unavailable",
      requestedBy: beaAuth.userId,
      agentVersion: 1,
      retryOf: null,
      retriedBy: retryId,
    },
    {
      id: retryId,
      status: "queued",
      outcome: null,
      requestedBy: beaAuth.userId,
      agentVersion: 2,
      retryOf: runId,
      retriedBy: null,
    },
  ]);
  expect(await queuedInLog(deps, owner, roomId)).toEqual([
    { runId, triggerSeq, retryOf: undefined },
    { runId: retryId, triggerSeq, retryOf: runId },
  ]);
  expect(deps.runLauncher.launched).toEqual([
    {
      runId: retryId,
      roomId,
      agentId,
      workspaceId: owner.workspaceId,
      requestedBy: beaAuth.userId,
      role: "member",
      retryOf: runId,
    },
  ]);
  expect(await attention(deps, owner, roomId)).toEqual([]);
});

// fails if: two clicks, or two clients at once, launch two runs for one line (#233)
it("ten simultaneous clicks of who asked and of an admin launch one run", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, runId } = await beaRunEnded(deps, "timeout");

  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => retryRun(deps, i % 2 === 0 ? beaAuth : owner, { roomId, runId })),
  );

  const ids = results.map((result) => (result.ok ? result.value.runId : result.error.code));
  expect(new Set(ids).size).toBe(1);
  expect(results.filter((result) => result.ok && result.value.retried)).toHaveLength(1);
  expect((await runsOf(deps, owner)).map((run) => run.retryOf)).toEqual([null, runId]);
  expect(new Set(deps.runLauncher.launched.map((request) => request.runId)).size).toBe(1);
});

// fails if: a member blocks Try again by taking, with a message of their own, the event id the system derives from
// the run (review of #235: the authorized click then answered 500)
it("a message that takes the event id of the run's retry is refused, and Try again still launches the run", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, cid: cidAuth, roomId, runId } = await beaRunEnded(deps, "model_unavailable");

  const squatted = await postMessage(deps, cidAuth, { roomId, eventId: retryEventId(runId), text: "mine" });
  const retried = await retryRun(deps, beaAuth, { roomId, runId }).catch((error: Error) => error.message);

  expect(squatted).toEqual({ ok: false, error: { code: "event_id_conflict" } });
  expect(retried).toMatchObject({ ok: true, value: { retried: true } });
  expect((await runsOf(deps, owner)).map((run) => run.retryOf)).toEqual([null, runId]);
});

// fails if: a click after the retry already ran launches another run, instead of answering the retry there is
it("trying again a run already tried again answers the same new run, and launches nothing new once it started", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, runId } = await beaRunEnded(deps, "step_limit");
  const first = await retryRun(deps, beaAuth, { roomId, runId });
  if (!first.ok) throw new Error(first.error.code);
  await changeRunState(deps, beaAuth, { runId: first.value.runId, status: "working" });
  deps.runLauncher.launched.length = 0;

  const again = await retryRun(deps, owner, { roomId, runId });

  expect(again).toEqual({ ok: true, value: { runId: first.value.runId, retried: false } });
  expect(deps.runLauncher.launched).toEqual([]);
  expect(await runsOf(deps, owner)).toHaveLength(2);
});

// fails if: the founder's rule is broken: a member who neither asked nor is an admin, or an Owner who only reads the
// Room, launches it again
it("a member who did not ask, and an Owner who only reads the Room, cannot try again", async () => {
  const deps = makeTestDeps();
  const { owner, cid: cidAuth, roomId, runId } = await beaRunEnded(deps, "model_unavailable");
  const { auth: olgaAuth } = await personIn(deps, owner.workspaceId, olga, "owner");

  const byCid = await retryRun(deps, cidAuth, { roomId, runId });
  const byOlga = await retryRun(deps, olgaAuth, { roomId, runId });

  expect(byCid).toEqual({ ok: false, error: { code: "cannot_retry_run" } });
  expect(byOlga).toEqual({ ok: false, error: { code: "cannot_retry_run" } });
  expect(await runsOf(deps, owner)).toHaveLength(1);
  expect(await attention(deps, owner, roomId)).toEqual([runId]);
});

// fails if: the line of a failed run in an archived Room offers Try again, which the Room refuses (#441), or loses
// Dismiss
it("in an archived Room the line of a failed run offers no Try again, only Dismiss", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, runId } = await beaRunEnded(deps, "model_unavailable", { launch: true });
  const offered = async () => {
    const listed = await listRunsNeedingAttention(deps, beaAuth, { roomId });
    if (!listed.ok) throw new Error(listed.error.code);
    return listed.value.map((run) => ({ runId: run.runId, canRetry: run.canRetry, canDismiss: run.canDismiss }));
  };
  const before = await offered();

  const archived = await archiveRoom(deps, owner, { roomId, eventId: randomUUID() });
  if (!archived.ok) throw new Error(archived.error.code);

  expect(before).toEqual([{ runId, canRetry: true, canDismiss: true }]);
  expect(await offered()).toEqual([{ runId, canRetry: false, canDismiss: true }]);
  expect(await retryRun(deps, beaAuth, { roomId, runId })).toEqual({ ok: false, error: { code: "room_archived" } });
});

// fails if: a person of another workspace learns that the Room or the run exists, or launches it
it("a person of another workspace finds neither the Room nor the run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await beaRunEnded(deps, "model_unavailable");
  const { auth: outsider } = await ownerOfNewWorkspace(deps, linus, "Globex");

  const refused = await retryRun(deps, outsider, { roomId, runId });

  expect(refused).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await runsOf(deps, owner)).toHaveLength(1);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: a run with nothing to try again (it was cancelled, ended done, or its line was dismissed) is launched again
it.each<{ name: string; ending: Ending; dismissed: boolean }>([
  { name: "cancelled with nothing written", ending: "nothing_posted", dismissed: false },
  { name: "done without posting", ending: "agent_not_in_room", dismissed: false },
  { name: "failed, its line dismissed", ending: "model_unavailable", dismissed: true },
])("a run $name cannot be tried again", async ({ ending, dismissed }) => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, runId } = await beaRunEnded(deps, ending);
  if (dismissed) await dismissRun(deps, beaAuth, { roomId, runId, eventId: randomUUID() });

  const refused = await retryRun(deps, beaAuth, { roomId, runId });

  expect(refused).toEqual({ ok: false, error: { code: "run_not_retryable" } });
  expect(await runsOf(deps, owner)).toHaveLength(1);
});

// fails if: Try again launches an agent taken out of the Room since, which can no longer answer there
it("a run whose agent left the Room cannot be tried again", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, agentId, runId } = await beaRunEnded(deps, "cost_limit");
  const removed = await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!removed.ok) throw new Error(removed.error.code);

  const refused = await retryRun(deps, beaAuth, { roomId, runId });

  expect(refused).toEqual({ ok: false, error: { code: "run_not_retryable" } });
  expect(await runsOf(deps, owner)).toHaveLength(1);
});
