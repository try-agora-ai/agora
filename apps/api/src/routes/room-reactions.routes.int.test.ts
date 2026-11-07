import { Problem, ReactionsResponse, RoomCreatedResponse, RoomEvent, WorkspaceResponse } from "@agora/contracts";
import { changeRunState, listRoomEvents, postRunReply, queueRuns } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace, personIn, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { toRoomEventDto } from "./rooms.dto.ts";

// fails if: a person's reaction is not stored and returned as a Room event
it("a person reacts to a message and reads the reaction after reopening", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const session = await signIn(deps, "google", { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const headers = { ...Object.fromEntries(session), "content-type": "application/json" };
  await expectJson(
    await app.request("/workspaces", { method: "POST", headers, body: JSON.stringify({ name: "Acme" }) }),
    201,
    WorkspaceResponse,
  );
  const room = await expectJson(
    await app.request("/rooms", { method: "POST", headers, body: JSON.stringify({ name: "Launch" }) }),
    201,
    RoomCreatedResponse,
  );
  const message = await expectJson(
    await app.request(`/rooms/${room.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000001", text: "Ready" }),
    }),
    201,
    RoomEvent,
  );
  const response = await app.request(`/rooms/${room.id}/reactions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000002", messageSeq: message.seq, emoji: "👍" }),
  });
  expect(response.status).toBe(201);
  const event = await expectJson(response, 201, RoomEvent);
  expect(event).toMatchObject({ type: "reaction.changed", payload: { messageSeq: message.seq, emoji: "👍" } });
  const reopened = await app.request(`/rooms/${room.id}/reactions?seqs=${message.seq}`, { headers });
  expect(reopened.status).toBe(200);
  expect(await expectJson(reopened, 200, ReactionsResponse)).toEqual({
    lastSeq: event.seq,
    reactions: [{ messageSeq: message.seq, userId: event.author.type === "user" ? event.author.id : "", emoji: "👍" }],
  });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("👍");
});

// fails if: invalid emojis reach the log, authentication is skipped, or another workspace learns about the Room
it("the reaction boundary validates the palette, requires a session and hides other workspaces", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const outsider = await ownerOfNewWorkspace(
    deps,
    { subject: "other", email: "other@globex.test", name: "Other" },
    "Globex",
  );
  const headers = { ...Object.fromEntries(ada.headers), "content-type": "application/json" };
  const created = await expectJson(
    await app.request("/rooms", { method: "POST", headers, body: JSON.stringify({ name: "Launch" }) }),
    201,
    RoomCreatedResponse,
  );
  const path = `/rooms/${created.id}/reactions`;
  const body = JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000005", messageSeq: 1, emoji: "👍" });
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers: { origin: deps.webOrigin, "content-type": "application/json" },
          body,
        }),
        401,
        Problem,
      )
    ).code,
  ).toBe("unauthorized");
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers: { ...Object.fromEntries(outsider.headers), "content-type": "application/json" },
          body,
        }),
        404,
        Problem,
      )
    ).code,
  ).toBe("not_found");
  expect(
    (await expectJson(await app.request(`${path}?seqs=1`, { headers: outsider.headers }), 404, Problem)).code,
  ).toBe("not_found");
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers,
          body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000006", messageSeq: 1, emoji: "🔥" }),
        }),
        400,
        Problem,
      )
    ).code,
  ).toBe("validation_failed");
  expect(JSON.stringify(deps.logger.lines)).not.toMatch(/👍|🔥/);
});

async function reactionRoom() {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const headers = { ...Object.fromEntries(ada.headers), "content-type": "application/json" };
  const room = await expectJson(
    await app.request("/rooms", { method: "POST", headers, body: JSON.stringify({ name: "Launch" }) }),
    201,
    RoomCreatedResponse,
  );
  const message = await expectJson(
    await app.request(`/rooms/${room.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000011", text: "Ready" }),
    }),
    201,
    RoomEvent,
  );
  return { deps, app, ada, headers, room, message, path: `/rooms/${room.id}/reactions` };
}

async function expectProblemResponse(
  response: Response,
  status: number,
  expected: { title: string; code: string; detail?: string },
) {
  expect(response.headers.get("content-type")).toContain("application/problem+json");
  expect(await expectJson(response, status, Problem)).toEqual({
    type: "about:blank",
    status,
    ...expected,
    requestId: response.headers.get("x-request-id"),
  });
}

// fails if: a reader writes a reaction or the forbidden response loses its status or explanation
it("an Owner reading without membership gets the complete forbidden response when reacting", async () => {
  const { deps, app, ada, message, path } = await reactionRoom();
  const reader = await personIn(
    deps,
    ada.auth.workspaceId,
    { subject: "reader", email: "reader@acme.test", name: "Reader" },
    "owner",
  );
  const response = await app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(reader.headers), "content-type": "application/json" },
    body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000012", messageSeq: message.seq, emoji: "✅" }),
  });
  await expectProblemResponse(response, 403, {
    title: "Forbidden",
    code: "forbidden",
    detail: "Only active members can react.",
  });
});

// fails if: archiving does not reject reactions with the complete archived problem
it("an archived Room rejects a reaction with its full problem body", async () => {
  const { app, headers, room, message, path } = await reactionRoom();
  await expectJson(
    await app.request(`/rooms/${room.id}/archive`, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000012" }),
    }),
    201,
    RoomEvent,
  );
  await expectProblemResponse(
    await app.request(path, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000013", messageSeq: message.seq, emoji: "👍" }),
    }),
    409,
    {
      title: "Room archived",
      code: "room_archived",
      detail: "This Room is archived. An admin of the Room can restore it.",
    },
  );
});

// fails if: a message's event id is reused for a reaction or its conflict response leaks the original event
it("an event id occupied by a message returns the full conflict response", async () => {
  const { app, headers, message, path } = await reactionRoom();
  await expectProblemResponse(
    await app.request(path, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventId: message.eventId, messageSeq: message.seq, emoji: "✅" }),
    }),
    409,
    {
      title: "Event id already used",
      code: "event_id_conflict",
      detail: "This eventId was already used in the Room. Send the change with a new eventId.",
    },
  );
});

// fails if: a retry gets a new seq or wrong status, a replacement leaves two choices, or withdrawal is not serialized
it("the response bodies preserve choice, retry, replacement and withdrawal", async () => {
  const { app, headers, ada, message, path } = await reactionRoom();
  const input = { eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000012", messageSeq: message.seq, emoji: "👍" };
  const post = (body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
  const first = await expectJson(await post(input), 201, RoomEvent);
  expect(first).toEqual({
    seq: 2,
    eventId: input.eventId,
    type: "reaction.changed",
    author: { type: "user", id: `user_${ada.auth.userId}` },
    payload: { messageSeq: 1, emoji: "👍" },
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  expect(await expectJson(await post(input), 200, RoomEvent)).toEqual(first);
  const replacement = await expectJson(
    await post({ ...input, eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000013", emoji: "✅" }),
    201,
    RoomEvent,
  );
  expect(replacement).toEqual({
    ...first,
    seq: 3,
    eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000013",
    payload: { messageSeq: 1, emoji: "✅" },
  });
  expect(await expectJson(await app.request(`${path}?seqs=1`, { headers }), 200, ReactionsResponse)).toEqual({
    lastSeq: 3,
    reactions: [{ messageSeq: 1, userId: `user_${ada.auth.userId}`, emoji: "✅" }],
  });
  const removed = await expectJson(
    await post({ ...input, eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000014", emoji: null }),
    201,
    RoomEvent,
  );
  expect(removed).toEqual({
    ...first,
    seq: 4,
    eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000014",
    payload: { messageSeq: 1, emoji: null },
  });
  expect(await expectJson(await app.request(`${path}?seqs=1`, { headers }), 200, ReactionsResponse)).toEqual({
    lastSeq: 4,
    reactions: [],
  });
});

// fails if: a denied read lacks its request logger, leaks the resource or returns an incomplete not-found body
it("a person outside the Room gets a complete not-found response and a request-scoped denial log", async () => {
  const { deps, app, ada, path, message } = await reactionRoom();
  const outsider = await personIn(
    deps,
    ada.auth.workspaceId,
    { subject: "bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  const read = await app.request(`${path}?seqs=1`, { headers: outsider.headers });
  const requestId = read.headers.get("x-request-id");
  await expectProblemResponse(read, 404, { title: "Not found", code: "not_found" });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room access denied", requestId, reason: "not_a_member" }),
  );
  await expectProblemResponse(
    await app.request(path, {
      method: "POST",
      headers: { ...Object.fromEntries(outsider.headers), "content-type": "application/json" },
      body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000012", messageSeq: message.seq, emoji: "👍" }),
    }),
    404,
    { title: "Not found", code: "not_found" },
  );
});

// fails if: malformed targets, query parameters or emojis bypass validation or lose the public problem contract
it.each([
  {
    method: "POST",
    suffix: "",
    body: { eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000015", messageSeq: 0, emoji: "👍" },
    field: "messageSeq",
  },
  {
    method: "POST",
    suffix: "",
    body: { eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000015", messageSeq: 1, emoji: "🔥" },
    field: "emoji",
  },
  { method: "GET", suffix: "?seqs=0", body: undefined, field: "seqs" },
])("the reaction route validates $field in its problem body", async ({ method, suffix, body, field }) => {
  const { app, headers, path } = await reactionRoom();
  const response = await app.request(`${path}${suffix}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const problem = await expectJson(response, 400, Problem);
  expect(problem).toEqual({
    type: "about:blank",
    status: 400,
    title: "Invalid request",
    code: "validation_failed",
    detail: expect.stringContaining(field),
    requestId: response.headers.get("x-request-id"),
  });
});

// fails if: an id for another entity or a bare UUID crosses the reaction route boundary
it.each(["user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4"])(
  "reaction reads and writes refuse invalid Room id %s",
  async (roomId) => {
    const { app, headers } = await reactionRoom();
    for (const request of [
      app.request(`/rooms/${roomId}/reactions?seqs=1`, { headers }),
      app.request(`/rooms/${roomId}/reactions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000021", messageSeq: 1, emoji: "👍" }),
      }),
    ]) {
      await expectProblemResponse(await request, 400, {
        title: "Invalid request",
        code: "validation_failed",
        detail: "roomId: Expected a room id (room_…)",
      });
    }
  },
);

// fails if: the boundary loses agent authorship or an agent reaction disappears after reopening
it("an agent reaction keeps its public identity in events and snapshots", async () => {
  const deps = makeTestDeps();
  const account = { subject: "atlas-reader", email: "reader@acme.test", name: "Reader" };
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, account, "@Atlas thanks!");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await postRunReply(deps, owner, { runId: run.runId, text: "🙏" });
  const session = await signIn(deps, "google", account);
  const app = createApp(deps);
  const response = await app.request(`/rooms/room_${roomId}/reactions?seqs=${requestSeq}`, {
    headers: Object.fromEntries(session),
  });
  expect(response.status).toBe(200);
  const snapshot = await response.json();
  expect(snapshot).toMatchObject({ reactions: [{ messageSeq: requestSeq, agentId: `agent_${agentId}`, emoji: "🙏" }] });
  expect(ReactionsResponse.safeParse(snapshot).success).toBe(true);
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  const reaction = events.value.events.find((event) => event.type === "reaction.changed");
  if (!reaction) throw new Error("No reaction");
  expect(RoomEvent.parse(toRoomEventDto(reaction))).toMatchObject({
    author: { type: "agent", id: `agent_${agentId}` },
    payload: { messageSeq: requestSeq, emoji: "🙏" },
  });
});
