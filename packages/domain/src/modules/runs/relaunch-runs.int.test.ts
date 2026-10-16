import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom } from "../../testing/join-room.ts";
import { personIn } from "../../testing/people.ts";
import { mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { removeFromWorkspace } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { queueRuns } from "./queue-runs.ts";
import { relaunchQueuedRuns } from "./relaunch-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// ADR-0034: the run's row is the outbox of its launch. A run left queued with no workflow (its launch failed after
// the message was announced) is launched again by the worker's sweep, without anyone resending the message.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** The deps with the clock at `iso`; makeTestDeps' clock stays at 2026-01-01T00:00:00Z, when the runs are asked for. */
const at = (deps: TestDeps, iso: string) => ({ ...deps, clock: { now: () => new Date(iso) } });

// fails if: a run whose launch failed stays queued until someone resends the message, a run is launched again before
// its first launch had the time to start it, a run that already started is launched again, or the launch acts with
// another role than the one the person who asked has now
it("a run left queued after its launch failed is launched again by the sweep, from every workspace; recent and working ones are not", async () => {
  const deps = makeTestDeps();
  const acme = await roomWithAgent(deps, ada, "we ship on Friday");
  const member = await personIn(deps, acme.owner.workspaceId, grace, "member");
  await joinRoom(deps, member.headers, acme.roomId);
  const globex = await roomWithAgent(deps, linus);
  const [elsewhere] = await queueRuns(deps, globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq,
    agentIds: [globex.agentId],
  });
  const second = await roomWithAgent(deps, { ...ada, subject: "google-ada-2", email: "ada2@acme.test" });
  const [working] = await queueRuns(deps, second.owner, {
    roomId: second.roomId,
    triggerSeq: second.requestSeq,
    agentIds: [second.agentId],
  });
  await changeRunState(deps, second.owner, { runId: working?.runId ?? "", status: "working" });
  const launchedBefore = deps.runLauncher.launched.length;
  deps.runLauncher.failNext(new Error("Temporal is out of reach"));

  const text = "@Atlas sum it up";
  const posted = await postMessageAndRequestRuns(deps, member.auth, {
    roomId: acme.roomId,
    eventId: randomUUID(),
    text,
    ...mentionOf(text, acme.agentId),
  });
  const tooSoon = await relaunchQueuedRuns(at(deps, "2026-01-01T00:00:04.000Z"), { queuedForMs: 5_000 });
  const late = await relaunchQueuedRuns(at(deps, "2026-01-01T00:00:06.000Z"), { queuedForMs: 5_000 });

  // The message is stored, so it answers success (orchestrator's decision on #19); the run waits for the sweep.
  expect(posted.ok).toBe(true);
  expect(tooSoon).toBe(0);
  expect(late).toBe(2);
  const relaunched = deps.runLauncher.launched.slice(launchedBefore);
  const mine = relaunched.find((request) => request.roomId === acme.roomId);
  expect(mine).toEqual({
    runId: expect.any(String),
    roomId: acme.roomId,
    agentId: acme.agentId,
    workspaceId: acme.owner.workspaceId,
    requestedBy: member.auth.userId,
    role: "member",
  });
  expect(relaunched.map((request) => request.runId).sort()).toEqual([mine?.runId, elsewhere?.runId].sort());
});

// fails if: the sweep launches again a queued run whose workflow exists already (started, its first step not yet
// done), adding a launch for nothing on every sweep
it("a queued run whose workflow exists already is not launched again", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  await deps.runLauncher.launch({
    runId: run?.runId ?? "",
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  });

  const relaunched = await relaunchQueuedRuns(at(deps, "2026-01-01T00:01:00.000Z"), { queuedForMs: 5_000 });

  expect(relaunched).toBe(0);
  expect(deps.runLauncher.launched.map((request) => request.runId)).toEqual([run?.runId]);
});

// fails if: a sweep launches only the oldest page of queued runs, so the ones after it wait while the first ones stay
// queued
it("a sweep launches every one of 101 runs left queued", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const queued = await Promise.all(
    Array.from({ length: 101 }, (_, index) =>
      queueRuns(deps, owner, { roomId, triggerSeq: 1_000 + index, agentIds: [agentId] }),
    ),
  );

  const relaunched = await relaunchQueuedRuns(at(deps, "2026-01-01T00:01:00.000Z"), { queuedForMs: 5_000 });

  expect(relaunched).toBe(101);
  expect(new Set(deps.runLauncher.launched.map((request) => request.runId))).toEqual(
    new Set(queued.flat().map((run) => run.runId)),
  );
});

// fails if: the sweep launches the run of a person who is no longer in the workspace, acting for someone who cannot
// act there any more
it("the run of a person who left the workspace is not launched again", async () => {
  const deps = makeTestDeps();
  const acme = await roomWithAgent(deps, ada);
  const member = await personIn(deps, acme.owner.workspaceId, grace, "member");
  await joinRoom(deps, member.headers, acme.roomId);
  await queueRuns(deps, member.auth, { roomId: acme.roomId, triggerSeq: acme.requestSeq, agentIds: [acme.agentId] });
  const removed = await removeFromWorkspace(deps, acme.owner, { userId: member.auth.userId });

  const relaunched = await relaunchQueuedRuns(at(deps, "2026-01-01T00:01:00.000Z"), { queuedForMs: 5_000 });

  expect(removed.ok).toBe(true);
  expect(relaunched).toBe(0);
  expect(deps.runLauncher.launched).toEqual([]);
});
