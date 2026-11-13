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
import { changeRunState, takeRunSteering } from "@agora/domain";
import { joinRoom, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0122: a person's message to an agent at work, through the route the web uses, goes into its run; the Room's log
// tells everyone in it, and no one outside it, which messages the run read.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

type App = ReturnType<typeof createApp>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${(9000 + counter).toString().padStart(12, "0")}`;
};
const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });
const toAtlas = (atlasId: string, text: string) => ({
  eventId: nextEventId(),
  text,
  mentions: [{ type: "agent", id: atlasId }],
  mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlasId }],
});

/** Ada's Room with Atlas working on her request, and Bea a member of it. */
async function scenario() {
  const deps = makeTestDeps();
  const app = createApp(deps);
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
  await post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: atlas.id });
  await expectJson(
    await post(app, session, `/rooms/${roomId}/messages`, toAtlas(atlas.id, "@Atlas sum it up")),
    201,
    RoomEvent,
  );
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const owner = { userId: fromPublicId("user", me.user.id) ?? "", workspaceId, role: "owner" as const };
  const working = await changeRunState(deps, owner, { runId: launched.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, workspaceId, "member");
  await joinRoom(deps, beaSession, fromPublicId("room", roomId) ?? "");
  return { deps, app, session, owner, roomId, atlasId: atlas.id, runId: launched.runId, beaSession };
}

const eventsOf = async (app: App, session: Headers, roomId: string) =>
  (await expectJson(await app.request(`/rooms/${roomId}/events`, { headers: session }), 200, RoomEventsResponse))
    .events;

// fails if: the route queues a second run for a message to an agent at work, or the receipt of the run reading it does
// not reach the Room's log in the contract's shape
it("a message to an agent at work queues no run, and the run's receipt reads in the Room's log", async () => {
  const { deps, app, session, owner, roomId, atlasId, runId, beaSession } = await scenario();

  const message = await expectJson(
    await post(app, beaSession, `/rooms/${roomId}/messages`, toAtlas(atlasId, "@Atlas also the Safari bug")),
    201,
    RoomEvent,
  );
  await takeRunSteering(deps, owner, { runId });

  const events = await eventsOf(app, session, roomId);
  expect(
    events.filter((event) => event.type === "run.state_changed" && event.payload.status === "queued"),
  ).toHaveLength(1);
  expect(deps.runLauncher.launched).toHaveLength(1);
  expect(events.flatMap((event) => (event.type === "run.messages_read" ? [event.payload] : []))).toEqual([
    { runId: `run_${runId}`, agentId: atlasId, messageSeqs: [message.seq] },
  ]);
});

// fails if: a person of another workspace learns of the Room, or of what its runs read
it("two workspaces: the receipts of a Room are not found from another workspace", async () => {
  const { deps, app, owner, roomId, atlasId, runId, beaSession } = await scenario();
  await post(app, beaSession, `/rooms/${roomId}/messages`, toAtlas(atlasId, "@Atlas also the Safari bug"));
  await takeRunSteering(deps, owner, { runId });
  const bobSession = await signIn(deps, "google", bob);
  await post(app, bobSession, "/workspaces", { name: "Globex" });

  await expectJson(await app.request(`/rooms/${roomId}/events`, { headers: bobSession }), 404, Problem);
});
