import {
  AgentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  StopRunResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { changeRunState, endStoppedRun } from "@agora/domain";
import { joinRoom, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #387: an active member of the Room stops a run or removes it from the queue, through the route the web uses.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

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
 * `account`'s Room "Launch" with Atlas in it, and a run of Atlas queued for its message: the message's mention asks
 * for it, as in the Room.
 */
async function roomWithRun(app: App, deps: TestDeps, account: typeof ada, workspaceName: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(
    await post(app, session, "/workspaces", { name: workspaceName }),
    201,
    WorkspaceResponse,
  );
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
  expect(
    (await post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: atlas.id })).status,
  ).toBe(201);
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
  const [launched] = deps.runLauncher.launched.filter((run) => run.roomId === fromPublicId("room", roomId));
  if (!launched) throw new Error("no run was launched");
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const owner = { userId: fromPublicId("user", me.user.id) ?? "", workspaceId, role: "owner" as const };
  const path = `/rooms/${roomId}/runs/run_${launched.runId}/stop`;
  return { session, owner, workspaceId, roomId, runId: launched.runId, path };
}

/** Ada's Room with a run, Bea a member of it, Cal of the workspace only, and Olga an Owner who is not in it. */
async function scenario() {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const room = await roomWithRun(app, deps, ada, "Acme");
  const person = async (account: typeof bea, role: "member" | "owner") => {
    const headers = await signIn(deps, "google", account);
    await joinWorkspace(deps, headers, room.workspaceId, role);
    return headers;
  };
  const beaSession = await person(bea, "member");
  await joinRoom(deps, beaSession, fromPublicId("room", room.roomId) ?? "");
  return {
    deps,
    app,
    ...room,
    beaSession,
    calSession: await person(cal, "member"),
    olgaSession: await person(olga, "owner"),
  };
}

const stateOf = async (app: App, session: Headers, roomId: string) => {
  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  const last = events.filter((event) => event.type === "run.state_changed").at(-1);
  return last?.type === "run.state_changed" ? last.payload : undefined;
};

// fails if: a member cannot remove a queued run, the Room does not say who removed it, or a run already removed is
// removed again, while the resend of the same request answers as it did (P10)
it("a member removes a queued run with 200, the Room says who, and removing it again is 409", async () => {
  const { app, beaSession, session, roomId, path } = await scenario();
  const eventId = nextEventId();

  const removed = await expectJson(await post(app, beaSession, path, { eventId }), 200, StopRunResponse);
  const resent = await expectJson(await post(app, beaSession, path, { eventId }), 200, StopRunResponse);
  const again = await expectJson(await post(app, session, path, { eventId: nextEventId() }), 409, Problem);

  expect(removed).toEqual({ outcome: "removed_from_queue" });
  expect(resent).toEqual({ outcome: "removed_from_queue" });
  expect(again.code).toBe("run_not_stoppable");
  const bea_ = await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);
  expect(await stateOf(app, session, roomId)).toMatchObject({
    status: "cancelled",
    reason: "removed_from_queue",
    stoppedBy: bea_.user.id,
  });
});

// fails if: a member cannot stop a working run, or the run is not told (P10, E8)
it("a member stops a working run with 202, and the run is told", async () => {
  const { app, deps, beaSession, owner, runId, path } = await scenario();
  const working = await changeRunState(deps, owner, { runId, status: "working" });
  expect(working.ok).toBe(true);

  const stopped = await expectJson(await post(app, beaSession, path, { eventId: nextEventId() }), 202, StopRunResponse);

  expect(stopped).toEqual({ outcome: "stopped" });
  expect(deps.runLauncher.stops).toEqual([runId]);
  const ended = await endStoppedRun(deps, owner, { runId });
  expect(ended.ok && ended.value.outcome).toBe("stopped");
  const late = await expectJson(await post(app, beaSession, path, { eventId: nextEventId() }), 409, Problem);
  expect(late.code).toBe("run_not_stoppable");
});

// fails if: a person who may not stop a run does, or learns more than the Room lets them: an Owner who only reads gets
// 403, and who does not read the Room, or a person of another workspace, 404, as for a run that does not exist
it("an Owner reading the Room gets 403, and who does not read it, or another workspace, 404", async () => {
  const { app, deps, olgaSession, calSession, roomId, path } = await scenario();
  const other = await roomWithRun(app, deps, bob, "Globex");

  const reader = await expectJson(await post(app, olgaSession, path, { eventId: nextEventId() }), 403, Problem);
  const outsider = await expectJson(await post(app, calSession, path, { eventId: nextEventId() }), 404, Problem);
  const stranger = await expectJson(await post(app, other.session, path, { eventId: nextEventId() }), 404, Problem);
  const crossed = await expectJson(
    await post(app, other.session, `/rooms/${other.roomId}/runs/run_${path.split("/run_")[1]}`, {
      eventId: nextEventId(),
    }),
    404,
    Problem,
  );

  expect(reader.code).toBe("forbidden");
  expect([outsider.code, stranger.code, crossed.code]).toEqual(["not_found", "not_found", "not_found"]);
  expect(deps.runLauncher.stops).toEqual([]);
  expect(await stateOf(app, other.session, other.roomId)).toMatchObject({ status: "queued" });
  expect(roomId).not.toBe(other.roomId);
});

// fails if: a stop without its eventId is taken
it("a stop without an eventId is 400", async () => {
  const { app, beaSession, path } = await scenario();

  const refused = await expectJson(await post(app, beaSession, path, {}), 400, Problem);

  expect(refused.code).toBe("validation_failed");
});
