import {
  AgentResponse,
  ConversationListResponse,
  ConversationResponse,
  ConversationSummary,
  fromPublicId,
  MeResponse,
  Problem,
  RoomEvent,
  RoomEventsResponse,
  RoomListResponse,
  TalkAudienceResponse,
  TalkableAgentsResponse,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import { changeRunState, endRunWithoutReply } from "@agora/domain";
import {
  FakeModelProvider,
  holdingWorkspace,
  joinWorkspace,
  makeTestDeps,
  signIn,
  startAndWait,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0086: the conversations of the personal chat through the routes the web calls. Only the owner reaches one; an
// Owner of the workspace and a person of another workspace get 404, as for one that does not exist.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

/** Test deps whose clock moves a second at each reading: conversations made one after the other sort in that order. */
function tickingDeps() {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  return makeTestDeps({
    clock: {
      now: () => {
        now += 1000;
        return new Date(now);
      },
    },
  });
}

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d61-${counter.toString().padStart(12, "0")}`;
};

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: typeof ada, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return { session, workspaceId: workspace.id };
}

/** Ada, Owner of Acme; Bea, a member of it; Linus, Owner of Globex. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await ownerOf(app, deps, ada, "Acme");
  const globex = await ownerOf(app, deps, linus, "Globex");
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspaceId) ?? "", "member");
  await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);
  return {
    owner: acme.session,
    bea: beaSession,
    outsider: globex.session,
    workspaceId: fromPublicId("workspace", acme.workspaceId) ?? "",
  };
}

// fails if: the owner cannot create, list, open, write in, rename or delete their conversation through the routes,
// or a deleted conversation still answers
it("the owner creates, lists, opens, writes in, renames and deletes a conversation", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea } = await scenario(app, deps);

  const created = await expectJson(await send(app, bea, "POST", "/conversations", {}), 201, ConversationSummary);
  expect(created.title).toBe(null);
  const id = created.id;
  const message = await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "Hi" });
  expect((await expectJson(message, 201, RoomEvent)).seq).toBe(1);
  const events = await expectJson(await app.request(`/rooms/${id}/events`, { headers: bea }), 200, RoomEventsResponse);
  expect(events.events.map((event) => [event.seq, event.type])).toEqual([
    [1, "message.posted"],
    [2, "run.state_changed"],
  ]);

  const opened = await expectJson(
    await app.request(`/conversations/${id}`, { headers: bea }),
    200,
    ConversationResponse,
  );
  expect(opened).toMatchObject({ id, title: null, lastSeq: 2 });
  const renamed = await send(app, bea, "PATCH", `/conversations/${id}`, { title: "  Launch  " });
  expect(await expectJson(renamed, 200, ConversationSummary)).toMatchObject({ id, title: "Launch" });
  const invalid = await send(app, bea, "PATCH", `/conversations/${id}`, { title: "" });
  expect((await expectJson(invalid, 400, Problem)).code).toBe("validation_failed");
  const listed = await expectJson(await app.request("/conversations", { headers: bea }), 200, ConversationListResponse);
  expect(listed).toEqual({ conversations: [{ id, title: "Launch", createdAt: created.createdAt, agentId: null }] });

  expect((await send(app, bea, "DELETE", `/conversations/${id}`)).status).toBe(204);
  expect((await app.request(`/conversations/${id}`, { headers: bea })).status).toBe(404);
  expect((await send(app, bea, "DELETE", `/conversations/${id}`)).status).toBe(404);
  expect((await app.request(`/rooms/${id}/events`, { headers: bea })).status).toBe(404);
  const listedAfter = await app.request("/conversations", { headers: bea });
  expect(await expectJson(listedAfter, 200, ConversationListResponse)).toEqual({ conversations: [] });
});

// fails if: an Owner of the workspace or a person of another workspace reaches a conversation by any route, sees it
// among the Rooms, or the web cannot page the list
it("an Owner and another workspace get 404 on every route of someone's conversation", async () => {
  const deps = tickingDeps();
  const app = createApp(deps);
  const { owner, bea, outsider } = await scenario(app, deps);
  const created = await send(app, bea, "POST", "/conversations", { title: "Private" });
  const { id } = await expectJson(created, 201, ConversationSummary);
  await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "only mine" });

  for (const other of [owner, outsider]) {
    const answers = [
      await app.request(`/conversations/${id}`, { headers: other }),
      await send(app, other, "PATCH", `/conversations/${id}`, { title: "Mine" }),
      await send(app, other, "DELETE", `/conversations/${id}`),
      await app.request(`/rooms/${id}`, { headers: other }),
      await app.request(`/rooms/${id}/events`, { headers: other }),
      await send(app, other, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "hi" }),
      await send(app, other, "POST", `/rooms/${id}/join`, { eventId: nextEventId() }),
      await app.request(`/realtime?room=${id}`, { headers: other }),
    ];
    for (const answer of answers) expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");
    const theirs = await expectJson(
      await app.request("/conversations", { headers: other }),
      200,
      ConversationListResponse,
    );
    expect(theirs.conversations).toEqual([]);
    const rooms = await expectJson(await app.request("/rooms", { headers: other }), 200, RoomListResponse);
    expect(rooms.rooms.map((room) => room.id)).not.toContain(id);
  }
  const all = await app.request("/rooms/all", { headers: owner });
  expect(all.status).toBe(200);
  expect(await all.text()).not.toContain(id);
  const stillThere = await app.request(`/conversations/${id}`, { headers: bea });
  expect(await expectJson(stillThere, 200, ConversationResponse)).toMatchObject({ title: "Private", lastSeq: 2 });

  // Pages: the cursor the list gives brings the next one.
  await send(app, bea, "POST", "/conversations", { title: "Second" });
  const first = await expectJson(
    await app.request("/conversations?limit=1", { headers: bea }),
    200,
    ConversationListResponse,
  );
  expect(first.conversations.map((conversation) => conversation.title)).toEqual(["Second"]);
  const second = await expectJson(
    await app.request(`/conversations?limit=1&before=${first.next}`, { headers: bea }),
    200,
    ConversationListResponse,
  );
  expect(second).toEqual({ conversations: [expect.objectContaining({ id, title: "Private" })] });
});

// fails if: a person removed from the workspace while the request ran gets a conversation instead of 401
it("a person removed from the workspace while creating a conversation gets 401", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, workspaceId } = await scenario(app, deps);
  const me = await expectJson(await app.request("/me", { headers: bea }), 200, MeResponse);
  const userId = fromPublicId("user", me.user.id) ?? "";
  const { pending } = await holdingWorkspace(workspaceId, async () => {
    const creating = await startAndWait(1, async () => send(app, bea, "POST", "/conversations", { title: "Late" }));
    await deps.db.$client.query(
      "update workspace_member set status = 'removed', removed_at = now() where workspace_id = $1 and user_id = $2",
      [workspaceId, userId],
    );
    return creating;
  });
  expect(await expectJson(await pending, 401, Problem)).toMatchObject({
    code: "unauthorized",
    title: "Sign in to continue",
  });
});

// fails if: the 101st personal message is stored or queued, a resend spends quota, or a different person/workspace shares it
it("100 personal messages per minute share a person's quota across conversations, with an idempotent resend", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, outsider } = await scenario(app, deps);
  const first = await expectJson(await send(app, bea, "POST", "/conversations", {}), 201, ConversationSummary);
  const second = await expectJson(await send(app, bea, "POST", "/conversations", {}), 201, ConversationSummary);
  const firstEventId = nextEventId();
  await expectJson(
    await send(app, bea, "POST", `/rooms/${first.id}/messages`, {
      eventId: firstEventId,
      text: "private limit question",
    }),
    201,
    RoomEvent,
  );
  for (let i = 1; i < 100; i++) {
    await expectJson(
      await send(app, bea, "POST", `/rooms/${i % 2 ? first.id : second.id}/messages`, {
        eventId: nextEventId(),
        text: "private limit question",
      }),
      201,
      RoomEvent,
    );
  }
  const before = await expectJson(
    await app.request(`/conversations/${second.id}`, { headers: bea }),
    200,
    ConversationResponse,
  );
  const refused = await send(app, bea, "POST", `/rooms/${second.id}/messages`, {
    eventId: nextEventId(),
    text: "private refused question",
  });
  const problem = await expectJson(refused, 429, Problem);
  expect(problem).toMatchObject({
    code: "rate_limited",
    title: "Too many messages",
    detail: "Send up to 100 personal messages per minute.",
  });
  expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(Number(refused.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
  // ADR-0097: one run at work per conversation; the others wait for it. The refused message counts for nothing.
  expect(deps.runLauncher.launched).toHaveLength(2);
  const after = await expectJson(
    await app.request(`/conversations/${second.id}`, { headers: bea }),
    200,
    ConversationResponse,
  );
  expect(after.lastSeq).toBe(before.lastSeq);
  await expectJson(
    await send(app, bea, "POST", `/rooms/${first.id}/messages`, {
      eventId: firstEventId,
      text: "private limit question",
    }),
    200,
    RoomEvent,
  );
  for (const session of [owner, outsider]) {
    const own = await expectJson(await send(app, session, "POST", "/conversations", {}), 201, ConversationSummary);
    await expectJson(
      await send(app, session, "POST", `/rooms/${own.id}/messages`, { eventId: nextEventId(), text: "my own quota" }),
      201,
      RoomEvent,
    );
    expect(
      (await send(app, session, "POST", `/rooms/${first.id}/messages`, { eventId: nextEventId(), text: "intrude" }))
        .status,
    ).toBe(404);
  }
  expect(JSON.stringify(deps.logger.lines)).not.toContain("private limit question");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("private refused question");
});

// fails if: no model creates a broken conversation run, or Try again reports success without an available model
it("Metis reports an unavailable model without persisting the message or a retry", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, outsider } = await scenario(app, deps);
  const conversation = await expectJson(await send(app, bea, "POST", "/conversations", {}), 201, ConversationSummary);
  const models = deps.modelProviders;
  deps.modelProviders = [];
  const unavailable = await send(app, bea, "POST", `/rooms/${conversation.id}/messages`, {
    eventId: nextEventId(),
    text: "Hi",
  });
  expect(await expectJson(unavailable, 503, Problem)).toMatchObject({
    code: "agent_assist_unavailable",
    title: "Metis unavailable",
    detail: "No model is available for Metis in this workspace. Try again when a model is available.",
  });
  expect(deps.runLauncher.launched).toEqual([]);
  const empty = await expectJson(
    await app.request(`/rooms/${conversation.id}/events`, { headers: bea }),
    200,
    RoomEventsResponse,
  );
  expect(empty.events).toEqual([]);
  deps.modelProviders = models;
  await expectJson(
    await send(app, bea, "POST", `/rooms/${conversation.id}/messages`, { eventId: nextEventId(), text: "Hi again" }),
    201,
    RoomEvent,
  );
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("No run");
  const auth = { userId: request.requestedBy, workspaceId: request.workspaceId, role: request.role };
  await changeRunState(deps, auth, { runId: request.runId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: request.runId, outcome: "model_unavailable" });
  deps.modelProviders = [];
  const retryPath = `/rooms/${conversation.id}/runs/${toPublicId("run", request.runId)}/retry`;
  expect(await expectJson(await send(app, bea, "POST", retryPath), 503, Problem)).toMatchObject({
    code: "agent_assist_unavailable",
    title: "Metis unavailable",
    detail: "No model is available for Metis in this workspace. Try again when a model is available.",
  });
  expect(deps.runLauncher.launched).toHaveLength(1);
  for (const other of [owner, outsider]) expect((await send(app, other, "POST", retryPath)).status).toBe(404);
});

// fails if: the routes let a member left out of an agent's audience open, list or write in a conversation with it, or
// keep a chosen member out; or another workspace reads or changes the audience (ADR-0169)
it("a conversation with an agent answers 404 to whoever is out of its audience, and the audience to who sees the agent", async () => {
  // Founder's rule for agents in tests and seeds: GPT-6 Luna.
  const deps = makeTestDeps({
    modelProviders: [new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }])],
  });
  const app = createApp(deps);
  const { owner, bea, outsider } = await scenario(app, deps);
  const oracle = { name: "Oracle", description: "Answers", instructions: "Be brief.", model: "gpt-6-luna" };
  const agent = await expectJson(await send(app, owner, "POST", "/agents", oracle), 201, AgentResponse);
  const me = await expectJson(await app.request("/me", { headers: bea }), 200, MeResponse);

  const talkable = await expectJson(
    await app.request("/conversations/agents", { headers: bea }),
    200,
    TalkableAgentsResponse,
  );
  expect(talkable).toEqual({ agents: [{ id: agent.id, name: "Oracle" }] });
  const created = await send(app, bea, "POST", "/conversations", { agentId: agent.id });
  const { id } = await expectJson(created, 201, ConversationSummary);
  const message = await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "Hi" });
  expect(message.status).toBe(201);
  expect(deps.runLauncher.launched.at(-1)?.agentId).toBe(fromPublicId("agent", agent.id));

  const audience = { kind: "chosen", userIds: [], groupIds: [] };
  expect((await send(app, bea, "PUT", `/agents/${agent.id}/talk-audience`, audience)).status).toBe(403);
  const narrowed = await send(app, owner, "PUT", `/agents/${agent.id}/talk-audience`, audience);
  expect(await expectJson(narrowed, 200, TalkAudienceResponse)).toEqual({
    kind: "chosen",
    people: [],
    groups: [],
    canChange: true,
    choices: {
      people: [expect.objectContaining({ name: "Ada" }), { id: me.user.id, name: "Bea" }],
      groups: [],
    },
  });
  const answers = [
    await send(app, bea, "POST", "/conversations", { agentId: agent.id }),
    await app.request(`/conversations/${id}`, { headers: bea }),
    await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "Still there?" }),
    await app.request(`/rooms/${id}`, { headers: bea }),
    await app.request(`/rooms/${id}/events`, { headers: bea }),
    await app.request(`/realtime?room=${id}`, { headers: bea }),
  ];
  for (const answer of answers) expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");
  const listed = await expectJson(await app.request("/conversations", { headers: bea }), 200, ConversationListResponse);
  expect(listed.conversations).toEqual([]);

  const chosen = { kind: "chosen", userIds: [me.user.id], groupIds: [] };
  const reopened = await send(app, owner, "PUT", `/agents/${agent.id}/talk-audience`, chosen);
  expect((await expectJson(reopened, 200, TalkAudienceResponse)).people).toEqual([{ id: me.user.id, name: "Bea" }]);
  expect((await app.request(`/conversations/${id}`, { headers: bea })).status).toBe(200);
  const history = await app.request(`/rooms/${id}/events`, { headers: bea });
  expect((await expectJson(history, 200, RoomEventsResponse)).events.map((event) => event.type)).toContain(
    "message.posted",
  );
  const again = await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "Back" });
  expect(again.status).toBe(201);
  // The Owner manages the agent and talks to it, yet Bea's conversation with it is hers alone.
  for (const answer of [
    await app.request(`/conversations/${id}`, { headers: owner }),
    await app.request(`/rooms/${id}/events`, { headers: owner }),
  ])
    expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");

  for (const answer of [
    await app.request(`/agents/${agent.id}/talk-audience`, { headers: outsider }),
    await send(app, outsider, "PUT", `/agents/${agent.id}/talk-audience`, audience),
    await send(app, outsider, "POST", "/conversations", { agentId: agent.id }),
  ])
    expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");
});
