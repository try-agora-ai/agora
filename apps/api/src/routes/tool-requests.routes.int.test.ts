import { randomUUID } from "node:crypto";
import {
  PendingToolRequestsResponse,
  Problem,
  RoomEventsResponse,
  RoomToolRequestsResponse,
  ToolRequestDecisionResponse,
  toPublicId,
} from "@agora/contracts";
import { enableWorkspaceFeature, requestToolForAgent } from "@agora/domain";
import {
  type FakeLinearMcpServer,
  linearTool,
  makeTestDeps,
  memberOfRoom,
  ownerOfNewWorkspace,
  roomWithAgent,
  signIn,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1405: the card of an agent's request for a Tool, the Owners' list in Manage and an Owner's decision, through the
// routes the web uses: the reason only in the Room, 404 to another workspace, 403 to a member who sees it.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const REASON = "To file the bug the Room found.";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/** Atlas in Ada's default Room, a Linear of the workspace it was not given, Bea a member of the Room, and the request. */
async function scenario() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const app = createApp(deps);
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const session = await signIn(deps, "google", ada);
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await enableWorkspaceFeature(deps, owner, "operation_search");
  await memberOfRoom(deps, owner, roomId, bea);
  const beaSession = await signIn(deps, "google", bea);
  const asked = await requestToolForAgent(deps, owner, {
    roomId,
    agentId,
    runId: randomUUID(),
    agentToolIds: [],
    byRoutine: false,
    permissionsVersion: null,
    toolPrefix: "linear_acme",
    reason: REASON,
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const room = toPublicId("room", roomId);
  return { deps, app, session, beaSession, room, agentId, toolId };
}

const decide = (app: ReturnType<typeof createApp>, session: Headers, id: string, decision: "accept" | "decline") =>
  app.request(`/tool-requests/${id}/decision`, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify({ decision }),
  });

// fails if: the card does not carry the Tool and the reason to a member who sees the Tools, Manage shows the reason,
// or the Owner's acceptance is not answered and written in the Room's log
it("a member reads the card, an Owner sees it in Manage without the reason, and accepts it", async () => {
  const { app, session, beaSession, room, agentId, toolId } = await scenario();

  const card = await expectJson(
    await app.request(`/tool-requests/room/${room}`, { headers: beaSession }),
    200,
    RoomToolRequestsResponse,
  );
  expect(card.canDecide).toBe(false);
  expect(card.requests).toEqual([
    {
      id: expect.stringMatching(/^toolrequest_/),
      seq: expect.any(Number),
      agent: { id: toPublicId("agent", agentId), name: "Atlas" },
      tool: { id: toPublicId("tool", toolId), name: "Linear" },
      reason: REASON,
      status: "pending",
      decidedBy: null,
      createdAt: expect.any(String),
    },
  ]);
  const id = card.requests[0]?.id ?? "";
  const manage = await expectJson(
    await app.request("/tool-requests", { headers: session }),
    200,
    PendingToolRequestsResponse,
  );
  expect(manage.requests).toEqual([
    {
      id,
      agent: { id: toPublicId("agent", agentId), name: "Atlas" },
      tool: { id: toPublicId("tool", toolId), name: "Linear" },
      room: { id: room, name: "General" },
      createdAt: expect.any(String),
    },
  ]);

  const decided = await expectJson(await decide(app, session, id, "accept"), 200, ToolRequestDecisionResponse);

  expect(decided).toEqual({ status: "accepted" });
  const log = await expectJson(
    await app.request(`/rooms/${room}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );
  const told = log.events.filter((event) => event.type.startsWith("tool_request."));
  // Nothing of the request in the log, which every member reads; the card says where its request was made.
  expect(told.map((event) => [event.type, event.payload])).toEqual([
    ["tool_request.created", {}],
    ["tool_request.accepted", {}],
  ]);
  expect(card.requests[0]?.seq).toBe(told[0]?.seq);
  const again = await expectJson(await decide(app, session, id, "decline"), 409, Problem);
  expect(again.code).toBe("tool_request_decided");
});

// fails if: a member decides, or another workspace learns the request or the Room exists
it("a member gets 403 on the decision, and another workspace gets 404 everywhere", async () => {
  const { deps, app, session, beaSession, room } = await scenario();
  const id =
    (
      await expectJson(
        await app.request(`/tool-requests/room/${room}`, { headers: session }),
        200,
        RoomToolRequestsResponse,
      )
    ).requests[0]?.id ?? "";
  const { headers: outsider } = await ownerOfNewWorkspace(deps, bob, "Globex");

  expect((await expectJson(await decide(app, beaSession, id, "accept"), 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(await decide(app, outsider, id, "accept"), 404, Problem)).code).toBe("not_found");
  expect((await app.request(`/tool-requests/room/${room}`, { headers: outsider })).status).toBe(404);
  expect((await app.request("/tool-requests", { headers: beaSession })).status).toBe(404);
  expect(
    await expectJson(await app.request("/tool-requests", { headers: outsider }), 200, PendingToolRequestsResponse),
  ).toEqual({ requests: [] });
  expect((await app.request(`/tool-requests/room/${room}`)).status).toBe(401);
});
