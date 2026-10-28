import {
  AgentResponse,
  CollectionResponse,
  fromPublicId,
  MeResponse,
  RealtimeAttention,
  RealtimeRoomEvent,
  RoomCreatedResponse,
  RoomEvent,
  RoomListResponse,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import {
  askApproval,
  type FakeLinearMcpServer,
  giveAtlasTools,
  joinRoom,
  joinWorkspace,
  linearTool,
  makeTestDeps,
  signIn,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";

// #388 (P12, E10 of epic #4): the notices of a pending approval through the routes the web uses: `pendingApprovals`
// in the list of Rooms, and `room.attention` on the person's stream, to every active member and to no one else.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const CANARY = "zebra-canary-7731";

type App = ReturnType<typeof createApp>;

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};
const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: json(session), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function userIdOf(app: App, session: Headers): Promise<string> {
  return (await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).user.id;
}

/**
 * Ada's Room "Launch" with Atlas given the Linear Tool, Bea and Cal members of it, the Collection Engineering linked
 * to it with a grant to both, and Cal also in his own Room "Hiring". Bob owns another workspace. `ask` makes Atlas's
 * run ask for `create_issue`, with the canary in its arguments.
 */
async function scenario() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const app = createApp(deps);
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(
    await send(app, session, "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const owner = {
    userId: fromPublicId("user", await userIdOf(app, session)) ?? "",
    workspaceId,
    role: "owner" as const,
  };
  const room = await expectJson(
    await send(app, session, "POST", "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const atlas = await expectJson(
    await send(app, session, "POST", "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  expect(
    (await send(app, session, "POST", `/rooms/${room.id}/agents`, { eventId: nextEventId(), agentId: atlas.id }))
      .status,
  ).toBe(201);
  const agentId = fromPublicId("agent", atlas.id) ?? "";
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = async (account: typeof bea) => {
    const headers = await signIn(deps, "google", account);
    await joinWorkspace(deps, headers, workspaceId, "member");
    await joinRoom(deps, headers, fromPublicId("room", room.id) ?? "");
    return { session: headers, userId: await userIdOf(app, headers) };
  };
  const beaOf = await member(bea);
  const calOf = await member(cal);
  const hiring = await expectJson(
    await send(app, calOf.session, "POST", "/rooms", { name: "Hiring" }),
    201,
    RoomCreatedResponse,
  );
  const collection = await expectJson(
    await send(app, session, "POST", "/collections", { name: "Engineering", items: [] }),
    201,
    CollectionResponse,
  );
  for (const person of [beaOf, calOf]) {
    expect((await send(app, session, "PUT", `/collections/${collection.id}/grants/${person.userId}`)).status).toBe(204);
  }
  expect(
    (
      await send(app, session, "POST", `/rooms/${room.id}/collections`, {
        eventId: nextEventId(),
        collectionId: collection.id,
      })
    ).status,
  ).toBe(201);
  const bobSession = await signIn(deps, "google", bob);
  await expectJson(await send(app, bobSession, "POST", "/workspaces", { name: "Globex" }), 201, WorkspaceResponse);
  const message = await expectJson(
    await send(app, session, "POST", `/rooms/${room.id}/messages`, {
      eventId: nextEventId(),
      text: "file the Safari bug",
    }),
    201,
    RoomEvent,
  );
  const ask = () =>
    askApproval(deps, owner, {
      roomId: fromPublicId("room", room.id) ?? "",
      agentId,
      triggerSeq: message.seq,
      toolId,
      args: { title: `Checkout fails on Safari ${CANARY}`, team: "ENG" },
    });
  const suspend = async () =>
    expect((await send(app, session, "DELETE", `/collections/${collection.id}/grants/${calOf.userId}`)).status).toBe(
      204,
    );
  return { app, session, bea: beaOf, cal: calOf, bobSession, roomId: room.id, hiringId: hiring.id, ask, suspend };
}

/** What the person's list of Rooms says of each, by name: the pending approvals, or that they are suspended. */
async function pendingIn(app: App, session: Headers) {
  const list = await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse);
  return Object.fromEntries(
    list.rooms.map((room) => [room.name, room.access === "member" ? room.pendingApprovals : "suspended"]),
  );
}

const decide = (app: App, session: Headers, roomId: string, approvalId: string) =>
  send(app, session, "POST", `/rooms/${roomId}/approvals/${toPublicId("approval", approvalId)}/decision`, {
    eventId: nextEventId(),
    decision: "approve",
  });

// fails if: the list of Rooms does not count a pending approval for every active member, still counts it once it is
// decided, gives the count to a suspended member, or another workspace sees any of it
it("every active member reads pendingApprovals 1 while the request waits and 0 once it is decided", async () => {
  const { app, session, bea, cal, bobSession, ask, suspend, roomId } = await scenario();
  await suspend();

  const { approvalId } = await ask();

  expect(await pendingIn(app, session)).toEqual({ General: 0, Launch: 1 });
  expect(await pendingIn(app, bea.session)).toEqual({ Launch: 1 });
  expect(await pendingIn(app, cal.session)).toEqual({ Hiring: 0, Launch: "suspended" });
  expect(await pendingIn(app, bobSession)).toEqual({ General: 0 });
  expect((await decide(app, bea.session, roomId, approvalId)).status).toBe(204);
  expect(await pendingIn(app, session)).toEqual({ General: 0, Launch: 0 });
  expect(await pendingIn(app, bea.session)).toEqual({ Launch: 0 });
});

// fails if: an active member's stream is not told of the request and of its decision, the notice carries anything of
// the request, or the stream of a member suspended in the Room is told
it("an active member's stream gets room.attention on the request and on the decision, and a suspended one's nothing", async () => {
  const { app, session, bea, cal, roomId, hiringId, ask, suspend } = await scenario();
  await suspend();
  const beaStream = openSse(await app.request(`/realtime?room=${roomId}`, { headers: bea.session }));
  const calStream = openSse(await app.request(`/realtime?room=${hiringId}`, { headers: cal.session }));
  try {
    expect((await beaStream.events(1))[0]?.event).toBe("ready");
    expect((await calStream.events(1))[0]?.event).toBe("ready");

    const { approvalId } = await ask();
    expect((await decide(app, session, roomId, approvalId)).status).toBe(204);

    // Bea's stream also carries the Room's events; only the notices of attention are looked at.
    const notices = [];
    while (notices.length < 3) {
      const [frame] = await beaStream.events(1);
      if (frame?.event === "room.attention") notices.push(frame);
    }
    expect(notices.map((frame) => RealtimeAttention.parse(JSON.parse(frame.data ?? "")))).toEqual([
      { roomId, kind: "working" },
      { roomId, kind: "approvals" },
      { roomId, kind: "approvals" },
    ]);
    expect(notices.filter((frame) => frame.data?.includes(CANARY))).toEqual([]);
    // A message in Hiring, after both: had Cal been told, the notice would have reached his stream before it.
    expect(
      (await send(app, cal.session, "POST", `/rooms/${hiringId}/messages`, { eventId: nextEventId(), text: "hi" }))
        .status,
    ).toBe(201);
    const [next] = await calStream.events(1);
    expect(next?.event).toBe("room.event");
    expect(RealtimeRoomEvent.parse(JSON.parse(next?.data ?? "")).roomId).toBe(hiringId);
  } finally {
    await Promise.all([beaStream.close(), calStream.close()]);
  }
});
