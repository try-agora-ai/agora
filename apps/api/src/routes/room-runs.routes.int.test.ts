import {
  AgentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RealtimeTyping,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { changeRunState, postRunReply } from "@agora/domain";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";
import { stream } from "../testing/realtime-scenario.ts";

// #18: a message of a person that mentions an agent of the Room asks it for a run, through the route the web uses.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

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

/** Ada's Room "Launch" in Acme with Atlas in it, and Bea in the workspace but not in the Room. */
async function scenario(app: App, deps: TestDeps) {
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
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
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", workspace.id) ?? "", "member");
  return { ada: { session, userId: me.user.id }, beaSession, roomId, atlasId: atlas.id, workspaceId: workspace.id };
}

const mentioningAtlas = (atlasId: string) => ({
  eventId: nextEventId(),
  text: "@Atlas sum it up",
  mentions: [{ type: "agent", id: atlasId }],
  mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlasId }],
});

// fails if: the route posts the message without asking the agent for its run, or launches it with public ids
it("a message mentioning an agent of the Room answers 201, writes the run queued and launches it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId, workspaceId } = await scenario(app, deps);

  const message = await expectJson(
    await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId)),
    201,
    RoomEvent,
  );

  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );
  const queued = events.at(-1);
  expect(queued).toMatchObject({
    type: "run.state_changed",
    author: { type: "system" },
    payload: { agentId: atlasId, status: "queued", triggerSeq: message.seq },
  });
  const runId = queued?.type === "run.state_changed" ? queued.payload.runId : "";
  expect(deps.runLauncher.launched).toEqual([
    {
      runId: fromPublicId("run", runId),
      roomId: fromPublicId("room", roomId),
      agentId: fromPublicId("agent", atlasId),
      workspaceId: fromPublicId("workspace", workspaceId),
      requestedBy: fromPublicId("user", owner.userId),
      role: "owner",
    },
  ]);
});

// fails if: a person who is not an active member of the Room gets an agent to work there
it("a person who is not a member of the Room gets 404, and no run is written or launched", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, beaSession, roomId, atlasId } = await scenario(app, deps);

  const res = await post(app, beaSession, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );
  expect(events.map((event) => event.type)).toEqual(["agent.added"]);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: Temporal out of reach makes a message already stored answer 500 (orchestrator's decision on #19: the run
// stays queued for the worker's sweep, ADR-0034), or the resend no longer launches the run
it("with Temporal out of reach the stored message answers 201, and the resend launches the run", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  const body = mentioningAtlas(atlasId);
  deps.runLauncher.failNext(new Error("Temporal is out of reach"));

  const first = await post(app, owner.session, `/rooms/${roomId}/messages`, body);
  const resent = await post(app, owner.session, `/rooms/${roomId}/messages`, body);

  expect(first.status).toBe(201);
  expect(resent.status).toBe(200);
  expect(deps.runLauncher.launched).toHaveLength(1);
});

// fails if: the reply of an agent's run (#19) does not reach the web as a message of the agent pointing at the request,
// or breaks the read of the log
it("the reply of a run reads in the log as a message of the agent with the seq of the request", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  const asked = await expectJson(
    await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId)),
    201,
    RoomEvent,
  );
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await postRunReply(deps, auth, { runId: launched.runId, text: "Friday." });

  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: owner.session }),
    200,
    RoomEventsResponse,
  );

  const reply = events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply).toMatchObject({
    author: { type: "agent", id: atlasId },
    payload: { text: "Friday.", replyToSeq: asked.seq },
  });
  expect(events.at(-1)).toMatchObject({ type: "run.state_changed", payload: { status: "done" } });
});

// fails if: the members' stream does not say that the agent writes while its run works, or names it by an id that is
// not an agent's, or a partial reply travels on it
it("while a run works the Room's stream says the agent writes, by its agent id, and then delivers the reply whole", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  await post(app, owner.session, `/rooms/${roomId}/messages`, mentioningAtlas(atlasId));
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  const sse = openSse(await stream(app, owner.session, `room=${roomId}`));
  await sse.events(1);

  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  const working = await sse.events(2);
  await postRunReply(deps, auth, { runId: launched.runId, text: "Friday." });
  const posted = await sse.events(3);

  const typing = (frames: typeof working) =>
    frames
      .filter((frame) => frame.event === "room.typing")
      .map((frame) => RealtimeTyping.parse(JSON.parse(frame.data ?? "")));
  expect(typing(working)).toEqual([{ roomId, typing: [{ type: "agent", id: atlasId }] }]);
  expect(typing(posted)).toEqual([{ roomId, typing: [] }]);
  const replies = posted
    .filter((frame) => frame.event === "room.event")
    .map((frame) => JSON.parse(frame.data ?? "").event)
    .filter((event) => event.type === "message.posted");
  expect(replies).toEqual([expect.objectContaining({ payload: expect.objectContaining({ text: "Friday." }) })]);
  await sse.close();
});
