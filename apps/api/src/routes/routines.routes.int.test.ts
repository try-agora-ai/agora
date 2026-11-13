import { randomUUID } from "node:crypto";
import {
  AgentResponse,
  CreatedRoutineResponse,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEventsResponse,
  RoutineFiringListResponse,
  RoutineFiringResponse,
  RoutineListResponse,
  RoutineResponse,
  WebhookAcceptedResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0117: the Routines' routes and the receiver of their webhooks, against the real app.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: json(session),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function owner(app: App, deps: TestDeps, account: typeof ada, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

/** Ada's Room "Launch" with Atlas in it. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await owner(app, deps, ada, "Acme");
  const room = await expectJson(
    await send(app, acme.session, "POST", "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const agent = await expectJson(
    await send(app, acme.session, "POST", "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  const added = await send(app, acme.session, "POST", `/rooms/${room.id}/agents`, {
    eventId: randomUUID(),
    agentId: agent.id,
  });
  expect(added.status).toBe(201);
  return { ...acme, roomId: room.id, agentId: agent.id };
}

const schedule = { type: "schedule", cron: "0 9 * * 1-5", timezone: "America/Sao_Paulo" };

// fails if: creating a Routine does not answer it, the list does not show it, or "Run now" sends nothing to the Room
it("a Routine is created, listed, run now and its request shows in the Room marked with it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agentId, userId } = await scenario(app, deps);

  const created = await expectJson(
    await send(app, session, "POST", "/routines", {
      name: "Daily standup",
      agentId,
      roomId,
      instructions: "Summarize yesterday.",
      trigger: schedule,
    }),
    201,
    CreatedRoutineResponse,
  );
  const listed = await expectJson(await app.request("/routines", { headers: session }), 200, RoutineListResponse);
  const ran = await expectJson(
    await send(app, session, "POST", `/routines/${created.routine.id}/run`, { eventId: randomUUID() }),
    201,
    RoutineFiringResponse,
  );
  const events = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  const firings = await expectJson(
    await app.request(`/routines/${created.routine.id}/firings`, { headers: session }),
    200,
    RoutineFiringListResponse,
  );

  expect(created.webhookPath).toBe(null);
  expect(listed.routines.map((routine) => [routine.name, routine.status, routine.room.name])).toEqual([
    ["Daily standup", "active", "Launch"],
  ]);
  expect([ran.trigger, ran.status]).toEqual(["manual", "requested"]);
  const request = events.events.at(-2);
  expect(request?.type === "message.posted" && [request.author.id, request.payload.routine]).toEqual([
    userId,
    { id: created.routine.id, name: "Daily standup" },
  ]);
  expect(firings.firings.map((firing) => [firing.trigger, firing.run?.status])).toEqual([["manual", "queued"]]);
});

// fails if: pause and resume do not change the state the API answers
it("pause and resume answer the Routine in its new state", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agentId } = await scenario(app, deps);
  const { routine } = await expectJson(
    await send(app, session, "POST", "/routines", {
      name: "R",
      agentId,
      roomId,
      instructions: "Hi.",
      trigger: schedule,
    }),
    201,
    CreatedRoutineResponse,
  );

  const paused = await expectJson(
    await send(app, session, "POST", `/routines/${routine.id}/pause`),
    200,
    RoutineResponse,
  );
  const resumed = await expectJson(
    await send(app, session, "POST", `/routines/${routine.id}/resume`),
    200,
    RoutineResponse,
  );

  expect([paused.status, paused.pausedReason, resumed.status]).toEqual(["paused", "manual", "active"]);
});

// fails if: the webhook needs a session, ignores its Idempotency-Key, or a wrong token is anything but a 404
it("a webhook fires without a session, once per Idempotency-Key, and a wrong token is a 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agentId } = await scenario(app, deps);
  const { webhookPath } = await expectJson(
    await send(app, session, "POST", "/routines", {
      name: "Monitor",
      agentId,
      roomId,
      instructions: "Check it.",
      trigger: { type: "webhook" },
    }),
    201,
    CreatedRoutineResponse,
  );
  if (!webhookPath) throw new Error("no webhook path");
  const call = (path: string) =>
    app.request(path, { method: "POST", headers: { "idempotency-key": "k1" }, body: '{"alert":"disk"}' });

  const first = await expectJson(await call(webhookPath), 202, WebhookAcceptedResponse);
  const again = await expectJson(await call(webhookPath), 202, WebhookAcceptedResponse);
  const wrong = await expectJson(await call(`${webhookPath}x`), 404, Problem);

  expect([first.duplicate, again.duplicate, wrong.code]).toEqual([false, true, "not_found"]);
  expect(deps.runLauncher.launched).toHaveLength(1);
});

// fails if: a person of another workspace reads or changes a Routine, or sees it listed
it("a Routine of another workspace is a 404 and is not listed", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agentId } = await scenario(app, deps);
  const { routine } = await expectJson(
    await send(app, session, "POST", "/routines", {
      name: "R",
      agentId,
      roomId,
      instructions: "Hi.",
      trigger: schedule,
    }),
    201,
    CreatedRoutineResponse,
  );
  const globex = await owner(app, deps, zed, "Globex");

  const listed = await expectJson(
    await app.request("/routines", { headers: globex.session }),
    200,
    RoutineListResponse,
  );
  const paused = await expectJson(
    await send(app, globex.session, "POST", `/routines/${routine.id}/pause`),
    404,
    Problem,
  );
  const firings = await expectJson(
    await app.request(`/routines/${routine.id}/firings`, { headers: globex.session }),
    404,
    Problem,
  );

  expect([listed.routines, paused.code, firings.code]).toEqual([[], "not_found", "not_found"]);
});

// fails if: a Routine is accepted for an agent the Room does not have, or without a session
it("a Routine for an agent not in the Room is refused, and the routes need a session", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await scenario(app, deps);
  const scout = await expectJson(
    await send(app, session, "POST", "/agents", {
      name: "Scout",
      description: "",
      instructions: "Hi.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );

  const refused = await expectJson(
    await send(app, session, "POST", "/routines", {
      name: "R",
      agentId: scout.id,
      roomId,
      instructions: "Hi.",
      trigger: schedule,
    }),
    422,
    Problem,
  );
  const anonymous = await app.request("/routines");

  expect([refused.code, anonymous.status]).toEqual(["routine_target_unavailable", 401]);
});

// fails if: a cron or a time zone out of shape reaches the scheduler
it("a schedule out of shape is refused by the contract", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agentId } = await scenario(app, deps);

  const res = await send(app, session, "POST", "/routines", {
    name: "R",
    agentId,
    roomId,
    instructions: "Hi.",
    trigger: { type: "schedule", cron: "every day", timezone: "Mars/Olympus" },
  });

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
  expect(deps.routineScheduler.schedules.size).toBe(0);
});
