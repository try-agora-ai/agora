import {
  AgentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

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

// fails if: Temporal out of reach loses the run silently instead of failing the request the client will resend
it("with Temporal out of reach the message answers 500, and the resend launches the run", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, roomId, atlasId } = await scenario(app, deps);
  const body = mentioningAtlas(atlasId);
  deps.runLauncher.failNext(new Error("Temporal is out of reach"));

  const first = await post(app, owner.session, `/rooms/${roomId}/messages`, body);
  const resent = await post(app, owner.session, `/rooms/${roomId}/messages`, body);

  expect(first.status).toBe(500);
  expect(resent.status).toBe(200);
  expect(deps.runLauncher.launched).toHaveLength(1);
});
