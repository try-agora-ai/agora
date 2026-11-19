import {
  AgentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RetryRunResponse,
  RoomCreatedResponse,
  RoomEvent,
  WorkspaceResponse,
  WorkspaceRunsResponse,
} from "@agora/contracts";
import { changeRunState, endCancelledRun, endRunWithoutReply } from "@agora/domain";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #22: the Owner's Runs, in Manage, through the route the web uses.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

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

/** `account`'s workspace with the Room "Launch", Atlas in it, and a mention of Atlas there: one queued run. */
async function workspaceWithRun(app: App, deps: TestDeps, account: typeof ada, name: string) {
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
  await expectJson(
    await post(app, session, `/rooms/${roomId}/messages`, {
      eventId: nextEventId(),
      text: "@Atlas sum it up",
      mentions: [{ type: "agent", id: atlas.id }],
      mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlas.id }],
    }),
    201,
    RoomEvent,
  );
  return { session, userId: me.user.id, workspaceId: workspace.id, roomId, atlasId: atlas.id };
}

// fails if: the route does not answer the Owner with the workspace's runs in the contract's shape, with public ids
it("an Owner gets the workspace's runs with who asked, the agent's version and model, and the total", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");

  const body = await expectJson(await app.request("/runs", { headers: acme.session }), 200, WorkspaceRunsResponse);

  expect(body.runs).toHaveLength(1);
  expect(body.runs[0]).toMatchObject({
    roomId: acme.roomId,
    roomName: "Launch",
    agentId: acme.atlasId,
    agentName: "Atlas",
    agentVersion: 1,
    model: "test-small",
    requestedBy: acme.userId,
    requesterName: "Ada",
    status: "queued",
    outcome: null,
    finishedAt: null,
    durationMs: null,
    steps: 0,
    costMicroUsd: 0,
  });
  expect(body.total).toEqual({ count: 1, costMicroUsd: 0 });
  expect(body.next).toBeNull();
});

// fails if: the filters of the query do not reach the domain, or a page does not say where the next one starts
it("the query filters by Room, agent, state and period, and pages with next", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");
  const runs = async (query: string) =>
    expectJson(await app.request(`/runs${query}`, { headers: acme.session }), 200, WorkspaceRunsResponse);

  expect((await runs(`?roomId=${acme.roomId}&agentId=${acme.atlasId}&status=queued`)).runs).toHaveLength(1);
  expect((await runs("?status=done")).runs).toEqual([]);
  // The test clock is fixed at 2026-01-01T00:00:00.000Z.
  expect((await runs("?from=2026-01-02T00:00:00.000Z")).total.count).toBe(0);
  expect((await runs("?to=2026-01-01T00:00:00.001Z")).total.count).toBe(1);
  const page = await runs("?limit=1");
  expect(page.next).toBeNull();
  const after = await runs(`?before=${encodeURIComponent(`2026-01-01T00:00:00.000Z_${page.runs[0]?.id}`)}`);
  expect(after.runs).toEqual([]);
  expect((await app.request("/runs?before=yesterday", { headers: acme.session })).status).toBe(400);
});

// fails if: a run cancelled before it wrote anything (#37) is left out of the Owner's Runs, answers outside the contract,
// or its state cannot be filtered
it("a cancelled run is listed as cancelled with nothing posted, and filtered by its state", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");
  const runs = async (query: string) =>
    expectJson(await app.request(`/runs${query}`, { headers: acme.session }), 200, WorkspaceRunsResponse);
  const runId = fromPublicId("run", (await runs("")).runs[0]?.id ?? "") ?? "";
  const auth = {
    userId: fromPublicId("user", acme.userId) ?? "",
    workspaceId: fromPublicId("workspace", acme.workspaceId) ?? "",
    role: "owner" as const,
  };
  await changeRunState(deps, auth, { runId, status: "working" });
  await endCancelledRun(deps, auth, { runId, text: "" });

  const cancelled = await runs("?status=cancelled");

  expect(cancelled.runs).toMatchObject([{ status: "cancelled", outcome: "nothing_posted" }]);
  expect(cancelled.total.count).toBe(1);
});

// fails if: the Owner's Runs do not say why the model could not be reached, so a failure of Agora's own auth with the
// provider reads as the model refusing (#1157); or a run failed without a reason, as every run before #1157, breaks
it("a failed run is listed with why its model could not be reached, and one without a reason with null", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await endRunWithoutReply(deps, auth, {
    runId: launched.runId,
    outcome: "model_refused",
    modelFailureReason: "oauth_auth",
  });
  const original = `run_${launched.runId}`;
  const { runId: retry } = await expectJson(
    await app.request(`/rooms/${acme.roomId}/runs/${original}/retry`, { method: "POST", headers: acme.session }),
    201,
    RetryRunResponse,
  );
  const retryId = fromPublicId("run", retry) ?? "";
  await changeRunState(deps, auth, { runId: retryId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: retryId, outcome: "model_refused" });

  const body = await expectJson(await app.request("/runs", { headers: acme.session }), 200, WorkspaceRunsResponse);

  const reasons = body.runs.map(({ id, outcome, modelFailureReason }) => ({ id, outcome, modelFailureReason }));
  expect(reasons).toHaveLength(2);
  expect(reasons).toEqual(
    expect.arrayContaining([
      { id: original, outcome: "model_refused", modelFailureReason: "oauth_auth" },
      { id: retry, outcome: "model_refused", modelFailureReason: null },
    ]),
  );
});

// fails if: a cursor of the right shape with an impossible date or a malformed id reaches the database and answers 500
it.each([
  ["an impossible date", `2026-99-99T99:99:99.999Z_run_${"a".repeat(36)}`],
  ["a malformed run id", `2026-01-01T00:00:00.000Z_run_${"-".repeat(36)}`],
  ["February 30th", "2026-02-30T00:00:00.000Z_run_0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"],
])("a before with %s is refused with 400", async (_, before) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");

  const res = await app.request(`/runs?before=${encodeURIComponent(before)}`, { headers: acme.session });

  const body = await expectJson(res, 400, Problem);
  expect(body.code).toBe("validation_failed");
});

// fails if: a member of the workspace reads its runs, or the refusal is not a permission error
it("a member of the workspace is refused the runs with 403", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspaceId) ?? "", "member");

  const refused = await app.request("/runs", { headers: beaSession });

  expect((await expectJson(refused, 403, Problem)).code).toBe("forbidden");
  expect((await app.request("/runs")).status).toBe(401);
});

// fails if: an Owner sees a run of another workspace
it("an Owner does not see the runs of another workspace", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");
  const globex = await workspaceWithRun(app, deps, zed, "Globex");

  const body = await expectJson(await app.request("/runs", { headers: globex.session }), 200, WorkspaceRunsResponse);

  expect(body.runs.map((run) => run.roomId)).toEqual([globex.roomId]);
  expect(body.runs.map((run) => run.roomId)).not.toContain(acme.roomId);
});

// fails if: the Owner's Runs do not show why a run failed, nor link it with the run "Try again" launched for it (#233)
it("a run tried again is listed with why it failed and the run that repeats it, and that run with the one it repeats", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await workspaceWithRun(app, deps, ada, "Acme");
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: launched.runId, outcome: "model_unavailable" });
  const original = `run_${launched.runId}`;
  const { runId: retry } = await expectJson(
    await app.request(`/rooms/${acme.roomId}/runs/${original}/retry`, { method: "POST", headers: acme.session }),
    201,
    RetryRunResponse,
  );

  const body = await expectJson(await app.request("/runs", { headers: acme.session }), 200, WorkspaceRunsResponse);

  const linked = body.runs.map((run) => ({
    id: run.id,
    status: run.status,
    outcome: run.outcome,
    retryOf: run.retryOf,
    retriedBy: run.retriedBy,
  }));
  expect(linked).toHaveLength(2);
  expect(linked).toEqual(
    expect.arrayContaining([
      { id: original, status: "failed", outcome: "model_unavailable", retryOf: null, retriedBy: retry },
      { id: retry, status: "queued", outcome: null, retryOf: original, retriedBy: null },
    ]),
  );
});
