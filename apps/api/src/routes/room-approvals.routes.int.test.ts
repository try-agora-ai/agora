import {
  AgentResponse,
  ApprovalRuleListResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RealtimeRoomEvent,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  toPublicId,
  WorkspaceResponse,
  WorkspaceRunsResponse,
} from "@agora/contracts";
import {
  beginGeneration,
  changeRunState,
  changeToolAudience,
  createCollection,
  expireApproval,
  followRoom,
  interruptAction,
  queueRuns,
  requestApproval,
  toolAccountLabels,
} from "@agora/domain";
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

// #386: an active member of the Room approves or declines an agent's request for a write of a Tool, through the route
// the web uses; every member reads the request whole in the Room's log.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };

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
const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });

/**
 * Ada's Room "Launch" with Atlas given the Linear Tool, Bea a member of it, Cal of the workspace only, Olga an Owner
 * who is not in it, and Atlas's run waiting for the approval of `create_issue`.
 */
async function scenario() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const app = createApp(deps);
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const owner = { userId: fromPublicId("user", me.user.id) ?? "", workspaceId, role: "owner" as const };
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
  const agentId = fromPublicId("agent", atlas.id) ?? "";
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const message = await post(app, session, `/rooms/${roomId}/messages`, {
    eventId: nextEventId(),
    text: "file the Safari bug",
  });
  const { seq: triggerSeq } = await expectJson(message, 201, RoomEvent);
  const people = async (account: typeof bea, role: "member" | "owner") => {
    const headers = await signIn(deps, "google", account);
    await joinWorkspace(deps, headers, workspaceId, role);
    return headers;
  };
  const beaSession = await people(bea, "member");
  await joinRoom(deps, beaSession, fromPublicId("room", roomId) ?? "");
  const calSession = await people(cal, "member");
  const olgaSession = await people(olga, "owner");
  const asked = await askApproval(deps, owner, {
    roomId: fromPublicId("room", roomId) ?? "",
    agentId,
    triggerSeq,
    toolId,
    args: ISSUE,
  });
  const path = `/rooms/${roomId}/approvals/${toPublicId("approval", asked.approvalId)}/decision`;
  return {
    deps,
    app,
    owner,
    session,
    beaSession,
    calSession,
    olgaSession,
    roomId,
    toolId,
    agentId,
    path,
    ...asked,
  };
}

const decide = (app: App, session: Headers, path: string, decision: "approve" | "decline" = "approve") =>
  post(app, session, path, { eventId: nextEventId(), decision });

// fails if: an active member's decision is not taken, does not reach the log by its author, a second one decides again,
// or the request does not reach every member whole (P3)
it("a member approves with 204, the log says who, a second decision is 409 and the request is read whole", async () => {
  const { app, session, beaSession, roomId, path, deps, runId, approvalId } = await scenario();

  expect((await decide(app, beaSession, path)).status).toBe(204);
  const again = await expectJson(await decide(app, session, path, "decline"), 409, Problem);

  expect(again.code).toBe("approval_not_pending");
  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );
  const requested = log.events.find((event) => event.type === "approval.requested");
  expect(requested?.type === "approval.requested" && requested.payload).toMatchObject({
    args: ISSUE,
    operation: "create_issue",
    toolName: "Linear",
    runId: toPublicId("run", runId),
  });
  const decided = log.events.filter(
    (event) => event.type === "approval.approved" || event.type === "approval.declined",
  );
  expect(decided.map((event) => event.type)).toEqual(["approval.approved"]);
  expect(decided[0]?.author.type === "user" && decided[0].author.id).toBe(
    toPublicId("user", (await deps.identity.readSession(beaSession))?.user.id ?? ""),
  );
  expect(deps.runLauncher.decisions).toEqual([{ runId, approvalId }]);
});

// fails if: an Owner who only reads the Room decides, or who does not read it, or has no session, learns it exists
it("an Owner who only reads gets 403, who does not read the Room 404, and no session 401", async () => {
  const { deps, app, olgaSession, calSession, path } = await scenario();
  const strangerSession = await signIn(deps, "google", bob);
  await post(app, strangerSession, "/workspaces", { name: "Globex" });

  expect((await expectJson(await decide(app, olgaSession, path), 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(await decide(app, calSession, path), 404, Problem)).code).toBe("not_found");
  expect((await expectJson(await decide(app, strangerSession, path), 404, Problem)).code).toBe("not_found");
  const anonymous = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ eventId: nextEventId(), decision: "approve" }),
  });
  expect(anonymous.status).toBe(401);
});

// fails if: a decision after the approval expired is taken, or not told so (P9)
it("deciding after the approval expired answers 409 approval_expired", async () => {
  const { deps, app, owner, beaSession, path, approvalId } = await scenario();
  await expireApproval(deps, owner, { approvalId });

  expect((await expectJson(await decide(app, beaSession, path, "decline"), 409, Problem)).code).toBe(
    "approval_expired",
  );
});

// fails if: the member's approval request lacks the stored public account or exposes credential metadata
it("a member reads the stored Tool account label without its token or vault metadata", async () => {
  const { app, beaSession, roomId } = await scenario();
  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );
  const request = log.events.find((event) => event.type === "approval.requested");
  expect(request?.payload).toMatchObject({ toolAccountName: "agora-bot@acme.test" });
  expect(request && Object.keys(request.payload).sort()).toEqual([
    "approvalId",
    "args",
    "expiresAt",
    "operation",
    "requestedBy",
    "runId",
    "toolAccountName",
    "toolId",
    "toolName",
  ]);
  expect(JSON.stringify(log)).not.toContain(TOKEN);
});

// fails if: a member outside the Tool audience gets the account label, or an Owner cannot read it
it("the account is omitted outside the Tool audience while its Owner can still read it", async () => {
  const { app, deps, owner, beaSession, olgaSession, roomId, toolId } = await scenario();
  const created = await createCollection(deps, owner, { name: "Private", items: [] });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error.code);
  expect((await changeToolAudience(deps, owner, { toolId, audienceCollectionId: created.value.id })).ok).toBe(true);
  const read = async (headers: Headers) =>
    expectJson(await app.request(`/rooms/${roomId}/events`, { headers }), 200, RoomEventsResponse);
  const member = await read(beaSession);
  const request = member.events.find((event) => event.type === "approval.requested");
  expect(request?.payload).not.toHaveProperty("toolAccountName");
  expect(JSON.stringify(member)).not.toContain("agora-bot@acme.test");
  const owned = await read(olgaSession);
  expect(owned.events.find((event) => event.type === "approval.requested")?.payload).toMatchObject({
    toolAccountName: "agora-bot@acme.test",
  });
});

// fails if: a second workspace, a nonmember or an anonymous caller can read the Room's account label
it("the approval account cannot be read outside the Room or workspace", async () => {
  const { app, deps, calSession, roomId } = await scenario();
  const stranger = await signIn(deps, "google", bob);
  await post(app, stranger, "/workspaces", { name: "Globex" });
  for (const headers of [stranger, calSession]) {
    const response = await app.request(`/rooms/${roomId}/events`, { headers });
    expect((await expectJson(response, 404, Problem)).code).toBe("not_found");
  }
  expect((await app.request(`/rooms/${roomId}/events`)).status).toBe(401);
});

// fails if: the live/replay path skips account projection or reveals it after the Tool leaves the Room audience
it("SSE approval replay includes only the account label the reader can see now", async () => {
  const { app, deps, owner, beaSession, roomId, toolId } = await scenario();
  const replay = async () => {
    const log = await expectJson(
      await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
      200,
      RoomEventsResponse,
    );
    const response = await app.request(`/realtime?room=${roomId}:0`, { headers: beaSession });
    const sse = openSse(response);
    try {
      const frames = await sse.events(log.events.length + 1);
      return frames
        .filter((frame) => frame.event === "room.event")
        .map((frame) => RealtimeRoomEvent.parse(JSON.parse(frame.data ?? "")))
        .find((frame) => frame.event.type === "approval.requested")?.event.payload;
    } finally {
      await sse.close();
    }
  };
  expect(await replay()).toMatchObject({ toolAccountName: "agora-bot@acme.test" });
  const created = await createCollection(deps, owner, { name: "Private", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  expect((await changeToolAudience(deps, owner, { toolId, audienceCollectionId: created.value.id })).ok).toBe(true);
  expect(await replay()).not.toHaveProperty("toolAccountName");
});

// fails if: the shared reader omits approval projection, shares the first person's Tool permissions, or projects
// outside the snapshot that authorized the page
it("a shared approval replay projects each reader's account label in the same permission snapshot", async () => {
  const { deps, owner, beaSession, roomId, toolId } = await scenario();
  const collection = await createCollection(deps, owner, { name: "Private", items: [] });
  if (!collection.ok) throw new Error(collection.error.code);
  expect((await changeToolAudience(deps, owner, { toolId, audienceCollectionId: collection.value.id })).ok).toBe(true);
  const beaIdentity = await deps.identity.readSession(beaSession);
  if (!beaIdentity) throw new Error("Bea must have a session");
  const beaAuth = { ...owner, userId: beaIdentity.user.id, role: "member" as const };
  const snapshots = new Set<Parameters<typeof toolAccountLabels>[0]>();
  const readers: string[] = [];
  const enriched = {
    ...deps,
    toolAccountLabels: async (...args: Parameters<typeof toolAccountLabels>) => {
      snapshots.add(args[0]);
      readers.push(args[1].userId);
      return toolAccountLabels(...args);
    },
  };
  const bareRoomId = fromPublicId("room", roomId) ?? "";
  const follows = await Promise.all(
    [owner, beaAuth].map((auth) => followRoom(enriched, auth, { roomId: bareRoomId, lastSeenSeq: 0 })),
  );
  const received = follows.map((follow) => {
    if (!follow.ok) throw new Error(follow.error.code);
    const request = Promise.withResolvers<unknown>();
    follow.value.start({
      async deliver(_roomId, events) {
        request.resolve(events.find((event) => event.type === "approval.requested")?.payload);
      },
      async end(_roomId, reason) {
        request.reject(new Error(reason));
      },
      fail(_roomId, error) {
        request.reject(error);
      },
    });
    return request.promise;
  });
  try {
    const [owned, member] = await Promise.all(received);
    expect(owned).toMatchObject({ toolAccountName: "agora-bot@acme.test" });
    expect(member).not.toHaveProperty("toolAccountName");
    expect(readers).toEqual([owner.userId, beaAuth.userId]);
    expect(snapshots.size).toBe(1);
    expect(deps.logger.lines.filter((line) => line.msg === "room page read").map((line) => line.streams)).toContain(2);
  } finally {
    await Promise.all(follows.map((follow) => (follow.ok ? follow.value.stop() : Promise.resolve())));
  }
});

// fails if: a request for the requester's own account (#626) reaches the Room's log without saying so, or the Owner's
// Runs do not tell the run waits for an account, not for a decision
it("a request for an account reads as one in the Room's log and in the Owner's Runs", async () => {
  const { deps, app, owner, session, beaSession, roomId, toolId, agentId } = await scenario();
  const message = await post(app, session, `/rooms/${roomId}/messages`, { eventId: nextEventId(), text: "and list" });
  const { seq } = await expectJson(message, 201, RoomEvent);
  const room = fromPublicId("room", roomId) ?? "";
  const [run] = await queueRuns(deps, owner, { roomId: room, triggerSeq: seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  await requestApproval(deps, owner, {
    runId: run.runId,
    park: 1,
    permissionsVersion: begun.value.permissionsVersion,
    action: { toolId, toolName: "Linear", operation: "list_issues", args: {}, needsAccount: true },
    ttlMs: 60_000,
  });

  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );

  expect(
    log.events.flatMap((event) => (event.type === "approval.requested" ? [event.payload.needsAccount] : [])),
  ).toEqual([undefined, true]);
  const runs = await expectJson(await app.request("/runs", { headers: session }), 200, WorkspaceRunsResponse);
  // Both asked at the same instant: their order is not the point.
  expect(runs.runs.map((each) => `${each.status}:${each.waitingForAccount}`).sort()).toEqual([
    "awaiting_approval:false",
    "awaiting_approval:true",
  ]);
});

// fails if: the Room's log through the API loses whether the Tool was called before an interruption, or misreads an
// expiry beside it (#493)
it.each([
  ["interrupted before the call", "interrupted"],
  ["expired", "expired"],
] as const)("an action %s reads whole in the Room's log", async (_, end) => {
  const { deps, app, owner, session, beaSession, roomId, path, runId, approvalId } = await scenario();
  if (end === "expired") await expireApproval(deps, owner, { approvalId });
  else {
    expect((await decide(app, session, path)).status).toBe(204);
    await interruptAction(deps, owner, { runId, approvalId });
  }

  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );

  const ids = { approvalId: toPublicId("approval", approvalId), runId: toPublicId("run", runId) };
  expect(
    log.events.flatMap((event) =>
      event.type === "action.finished" || event.type === "approval.expired" ? [[event.type, event.payload]] : [],
    ),
  ).toEqual(
    end === "expired"
      ? [["approval.expired", ids]]
      : [["action.finished", { ...ids, status: "interrupted", toolCalled: false }]],
  );
});

// fails if: the reason of a decline is lost on its way to the Room's log, or a decline takes "Always allow"
it("a decline's reason reaches the log; a decline with always allow is refused with 400", async () => {
  const { app, beaSession, roomId, path } = await scenario();

  const mixed = await post(app, beaSession, path, { eventId: nextEventId(), decision: "decline", alwaysAllow: "room" });
  expect(mixed.status).toBe(400);
  const declined = await post(app, beaSession, path, {
    eventId: nextEventId(),
    decision: "decline",
    reason: "Wrong team",
  });
  expect(declined.status).toBe(204);

  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );
  const decision = log.events.find((event) => event.type === "approval.declined");
  expect(decision?.payload).toMatchObject({ reason: "Wrong team" });
});

// fails if: "Always allow" makes no rule, the rule is listed or revoked by someone other than who made it or an Owner,
// another workspace sees it, or the list needs no session (ADR-0117)
it("always allow makes a rule that its maker and an Owner list and revoke, and nobody else, nor another workspace", async () => {
  const { app, deps, beaSession, calSession, olgaSession, roomId, path, agentId } = await scenario();

  const approved = await post(app, beaSession, path, {
    eventId: nextEventId(),
    decision: "approve",
    alwaysAllow: "room",
  });
  expect(approved.status).toBe(204);
  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: beaSession }),
    200,
    RoomEventsResponse,
  );
  const decision = log.events.find((event) => event.type === "approval.approved");
  expect(decision?.payload).toMatchObject({ rule: { scope: "room" } });

  const query = `/approval-rules?agentId=${toPublicId("agent", agentId)}`;
  const mine = await expectJson(await app.request(query, { headers: beaSession }), 200, ApprovalRuleListResponse);
  expect(mine.rules).toHaveLength(1);
  expect(mine.rules[0]).toMatchObject({ operation: "create_issue", tool: { name: "Linear" }, room: { id: roomId } });
  const owner = await expectJson(
    await app.request("/approval-rules", { headers: olgaSession }),
    200,
    ApprovalRuleListResponse,
  );
  expect(owner.rules.map((rule) => rule.id)).toEqual(mine.rules.map((rule) => rule.id));
  const other = await expectJson(
    await app.request("/approval-rules", { headers: calSession }),
    200,
    ApprovalRuleListResponse,
  );
  expect(other.rules).toEqual([]);
  const bobSession = await signIn(deps, "google", bob);
  await post(app, bobSession, "/workspaces", { name: "Globex" });
  const globex = await expectJson(
    await app.request("/approval-rules", { headers: bobSession }),
    200,
    ApprovalRuleListResponse,
  );
  expect(globex.rules).toEqual([]);
  expect((await app.request("/approval-rules")).status).toBe(401);

  const rulePath = `/approval-rules/${mine.rules[0]?.id}`;
  expect((await app.request(rulePath, { method: "DELETE", headers: calSession })).status).toBe(404);
  expect((await app.request(rulePath, { method: "DELETE", headers: bobSession })).status).toBe(404);
  expect((await app.request(rulePath, { method: "DELETE", headers: beaSession })).status).toBe(204);
  const after = await expectJson(await app.request(query, { headers: beaSession }), 200, ApprovalRuleListResponse);
  expect(after.rules).toEqual([]);
});
