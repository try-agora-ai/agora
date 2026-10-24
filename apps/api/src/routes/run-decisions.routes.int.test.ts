import {
  AgentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  WorkspaceResponse,
  WorkspaceRunResponse,
  WorkspaceRunsResponse,
} from "@agora/contracts";
import { beginGeneration, changeRunState, checkRunReply, endRunWithoutReply, postRunReply } from "@agora/domain";
import { FakeOutputChecker, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #311: the gate's and the checker's decisions in Manage → Runs, through the routes the web uses (epic #3, P11).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const canary = "wombatcanary";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });

/**
 * `account`'s workspace with Atlas in the Room "Launch" and `mentions` messages mentioning it, each carrying the
 * canary: as many queued runs, oldest first.
 */
async function workspaceWithRuns(app: App, deps: TestDeps, account: typeof ada, name: string, mentions = 1) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const roomId = (await expectJson(await post(app, session, "/rooms", { name: "Launch" }), 201, RoomCreatedResponse))
    .id;
  const atlas = await expectJson(
    await post(app, session, "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  await post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: atlas.id });
  for (let i = 0; i < mentions; i += 1) {
    await expectJson(
      await post(app, session, `/rooms/${roomId}/messages`, {
        eventId: nextEventId(),
        text: `@Atlas ${canary} sum it up`,
        mentions: [{ type: "agent", id: atlas.id }],
        mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlas.id }],
      }),
      201,
      RoomEvent,
    );
  }
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const runs = deps.runLauncher.launched.filter((launched) => launched.workspaceId === workspaceId);
  const auth = { userId: fromPublicId("user", me.user.id) ?? "", workspaceId, role: "owner" as const };
  return { session, auth, workspaceId, runIds: runs.map((launched) => launched.runId) };
}

type Workspace = Awaited<ReturnType<typeof workspaceWithRuns>>;

/** The run redone twice, its reply posted with the canary, and flagged by the checker. */
async function redoneTwiceAndFlagged(deps: TestDeps, { auth }: Workspace, runId: string) {
  await changeRunState(deps, auth, { runId, status: "working" });
  await beginGeneration(deps, auth, { runId, redo: { count: 1, reason: "permissions_changed" } });
  await beginGeneration(deps, auth, { runId, redo: { count: 2, reason: "citation_outside_room" } });
  const text = `It ships Friday, ${canary}.`;
  const posted = await postRunReply(deps, auth, { runId, text });
  if (!posted.ok) throw new Error(posted.error.code);
  const outputChecker = new FakeOutputChecker().willReturn({ verdict: "unsupported", score: 0.91 });
  await checkRunReply({ ...deps, outputChecker }, auth, {
    runId,
    text,
    sources: [],
    timeoutMs: 1_000,
    lastAttempt: true,
  });
}

/** The run redone twice and held for the change of permissions. */
async function held(deps: TestDeps, { auth }: Workspace, runId: string) {
  await changeRunState(deps, auth, { runId, status: "working" });
  await beginGeneration(deps, auth, { runId, redo: { count: 1, reason: "permissions_changed" } });
  await beginGeneration(deps, auth, { runId, redo: { count: 2, reason: "permissions_changed" } });
  await endRunWithoutReply(deps, auth, { runId, outcome: "permissions_changed" });
}

/** The run's reply posted at once. */
async function released(deps: TestDeps, { auth }: Workspace, runId: string) {
  await changeRunState(deps, auth, { runId, status: "working" });
  const posted = await postRunReply(deps, auth, { runId, text: `Fine, ${canary}.` });
  if (!posted.ok) throw new Error(posted.error.code);
}

// fails if: the list misses the gate's decision or the checker's verdict, the decision filter does not reach the
// domain, or the response carries the text of the request or of the reply
it("the Owner's Runs show Redone ×2, Held, Released and Flagged, filter by decision, and carry no text", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRuns(app, deps, ada, "Acme", 3);
  const [first = "", second = "", third = ""] = acme.runIds;
  await redoneTwiceAndFlagged(deps, acme, first);
  await held(deps, acme, second);
  await released(deps, acme, third);
  const read = async (query: string) => {
    const res = await app.request(`/runs${query}`, { headers: acme.session });
    const raw = await res.clone().text();
    return { raw, body: await expectJson(res, 200, WorkspaceRunsResponse) };
  };

  const all = await read("");
  const flagged = await read("?decision=flagged");
  const heldOrRedone = await read("?decision=held_or_redone");

  const decisions = (body: WorkspaceRunsResponse) =>
    Object.fromEntries(body.runs.map((run) => [run.id, [run.gate, run.checker]]));
  expect(decisions(all.body)).toEqual({
    [`run_${first}`]: [{ decision: "redone", redoCount: 2 }, "flagged"],
    [`run_${second}`]: [{ decision: "held", redoCount: 2 }, null],
    [`run_${third}`]: [{ decision: "released", redoCount: 0 }, null],
  });
  expect(flagged.body.runs.map((run) => run.id)).toEqual([`run_${first}`]);
  expect(flagged.body.total.count).toBe(1);
  expect(heldOrRedone.body.runs.map((run) => run.id).sort()).toEqual([`run_${first}`, `run_${second}`].sort());
  expect(heldOrRedone.body.total.count).toBe(2);
  expect((await app.request("/runs?decision=everything", { headers: acme.session })).status).toBe(400);
  for (const { raw } of [all, flagged, heldOrRedone]) expect(raw).not.toContain(canary);
});

// fails if: the detail misses a decision of the gate, its order, time or reason, the checker's score, or carries text
it("a run's detail has the gate's decisions in order with their reason and time, and the checker's score", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRuns(app, deps, ada, "Acme");
  const runId = acme.runIds[0] ?? "";
  await redoneTwiceAndFlagged(deps, acme, runId);

  const res = await app.request(`/runs/run_${runId}`, { headers: acme.session });

  expect(await res.clone().text()).not.toContain(canary);
  const body = await expectJson(res, 200, WorkspaceRunResponse);
  expect(body.run).toMatchObject({
    id: `run_${runId}`,
    gate: { decision: "redone", redoCount: 2 },
    checker: "flagged",
  });
  // The test clock is fixed at 2026-01-01T00:00:00.000Z.
  expect(body.gate).toEqual([
    { decision: "redone", reason: "permissions_changed", at: "2026-01-01T00:00:00.000Z" },
    { decision: "redone", reason: "citation_outside_room", at: "2026-01-01T00:00:00.000Z" },
    { decision: "released", reason: null, at: "2026-01-01T00:00:00.000Z" },
  ]);
  expect(body.checker).toEqual({ verdict: "flagged", score: 0.91, failure: null, at: "2026-01-01T00:00:00.000Z" });
});

// fails if: a member of the workspace, or an Owner of another one, reads a run's detail or learns that it exists
it("a member of the workspace and an Owner of another one get 404 for a run's detail", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRuns(app, deps, ada, "Acme");
  const runId = acme.runIds[0] ?? "";
  await released(deps, acme, runId);
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, acme.workspaceId, "member");
  const globex = await workspaceWithRuns(app, deps, zed, "Globex");

  const asMember = await app.request(`/runs/run_${runId}`, { headers: beaSession });
  const asOtherOwner = await app.request(`/runs/run_${runId}`, { headers: globex.session });
  const missing = await app.request("/runs/run_0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", { headers: acme.session });

  expect((await expectJson(asMember, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(asOtherOwner, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(missing, 404, Problem)).code).toBe("not_found");
  expect((await app.request(`/runs/run_${runId}`)).status).toBe(401);
  await expectJson(await app.request(`/runs/run_${runId}`, { headers: acme.session }), 200, WorkspaceRunResponse);
});

// fails if: the list or the detail says a run started when it was asked for, or gives a start to a run still queued
it("a run started when it left the queue, and one still queued has no start, in the list and in the detail", async () => {
  let now = new Date("2026-03-01T10:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const app = createApp(deps);
  const acme = await workspaceWithRuns(app, deps, ada, "Acme", 2);
  const [startedId = "", queuedId = ""] = acme.runIds;
  now = new Date("2026-03-01T10:05:00.000Z");
  await changeRunState(deps, acme.auth, { runId: startedId, status: "working" });
  const runOf = async (runId: string) =>
    (await expectJson(await app.request(`/runs/run_${runId}`, { headers: acme.session }), 200, WorkspaceRunResponse))
      .run;

  const list = await expectJson(await app.request("/runs", { headers: acme.session }), 200, WorkspaceRunsResponse);

  expect(Object.fromEntries(list.runs.map((run) => [run.id, [run.createdAt, run.startedAt]]))).toEqual({
    [`run_${startedId}`]: ["2026-03-01T10:00:00.000Z", "2026-03-01T10:05:00.000Z"],
    [`run_${queuedId}`]: ["2026-03-01T10:00:00.000Z", null],
  });
  expect((await runOf(startedId)).startedAt).toBe("2026-03-01T10:05:00.000Z");
  expect((await runOf(queuedId)).startedAt).toBe(null);
});
