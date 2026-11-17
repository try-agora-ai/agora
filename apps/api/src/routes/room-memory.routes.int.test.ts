import { randomUUID } from "node:crypto";
import {
  fromPublicId,
  MemoryHistoryResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RoomMemoryResponse,
  toPublicId,
} from "@agora/contracts";
import { admitRoomMemory, postMessage } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const LAUNCH = "We launch the beta on 10 January";

async function scenario() {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const bea = await personIn(
    deps,
    ada.auth.workspaceId,
    { subject: "bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  const send = (who: { headers: Headers }, method: string, path: string, body?: unknown) => {
    const headers = new Headers(who.headers);
    headers.set("content-type", "application/json");
    return app.request(path, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  };
  const room = await expectJson(await send(ada, "POST", "/rooms", { name: "Launch" }), 201, RoomCreatedResponse);
  const members = `/rooms/${room.id}/members`;
  expect(
    (await send(ada, "POST", members, { eventId: randomUUID(), userId: toPublicId("user", bea.auth.userId) })).status,
  ).toBe(201);
  const message = await expectJson(
    await send(bea, "POST", `/rooms/${room.id}/messages`, { eventId: randomUUID(), text: "Launch on 10 Jan?" }),
    201,
    RoomEvent,
  );
  const memory = `/rooms/${room.id}/memory`;
  const mark = (who: { headers: Headers }, statement: string, extra: Record<string, unknown> = {}) =>
    send(who, "POST", memory, { eventId: randomUUID(), kind: "decision", statement, sourceSeq: message.seq, ...extra });
  return { deps, ada, bea, send, memory, mark };
}

// fails if: "Mark as decision" does not answer with its event, or the panel and History do not show the item
it("a member marks a decision and reads it in the panel and in its History", async () => {
  const { bea, send, memory, mark } = await scenario();
  const event = await expectJson(await mark(bea, LAUNCH), 201, RoomEvent);
  if (event.type !== "memory.confirmed") throw new Error(event.type);
  expect(JSON.stringify(event)).not.toContain("beta");

  const panel = await expectJson(await send(bea, "GET", memory), 200, RoomMemoryResponse);
  expect(panel.items.map((item) => [item.memoryId, item.statement, item.confirmedBy, item.canErase])).toEqual([
    [event.payload.memoryId, LAUNCH, toPublicId("user", bea.auth.userId), true],
  ]);
  expect([panel.enabled, panel.canChange, panel.canManage]).toEqual([true, true, false]);
  const history = await expectJson(
    await send(bea, "GET", `${memory}/${event.payload.memoryId}/history`),
    200,
    MemoryHistoryResponse,
  );
  expect(history.items.map((item) => item.status)).toEqual(["active"]);
});

// fails if: a refusal of the gates does not reach the web with its code, or "Replace it?" lacks the similar item
it.each([
  { statement: "We launch the beta on 11 January", status: 409, code: "possible_duplicate" },
  { statement: LAUNCH, status: 409, code: "duplicate" },
  { statement: "The staging password: hunter2hunter2", status: 422, code: "sensitive" },
  { statement: "Too short", status: 400, code: "validation_failed" },
])("a mark refused with $code answers $status", async ({ statement, status, code }) => {
  const { bea, mark } = await scenario();
  const first = await expectJson(await mark(bea, LAUNCH), 201, RoomEvent);
  const refused = await expectJson(await mark(bea, statement), status, Problem);
  expect(refused.code).toBe(code);
  if (code === "possible_duplicate" && first.type === "memory.confirmed")
    expect(refused.similar).toEqual([{ memoryId: first.payload.memoryId, statement: LAUNCH }]);
});

// fails if: Forget, Delete permanently or the switch are open to who the policy does not allow
it("any member forgets; only the admin or who confirmed deletes permanently; only the admin turns memory off", async () => {
  const { ada, bea, send, memory, mark } = await scenario();
  const first = await expectJson(await mark(ada, LAUNCH), 201, RoomEvent);
  if (first.type !== "memory.confirmed") throw new Error(first.type);
  const item = `${memory}/${first.payload.memoryId}`;

  expect(
    (await expectJson(await send(bea, "POST", `${item}/erase`, { eventId: randomUUID() }), 403, Problem)).code,
  ).toBe("forbidden");
  expect((await expectJson(await send(bea, "PUT", `${memory}/settings`, { enabled: false }), 403, Problem)).code).toBe(
    "forbidden",
  );
  expect(
    (await expectJson(await send(bea, "POST", `${item}/forget`, { eventId: randomUUID() }), 201, RoomEvent)).type,
  ).toBe("memory.retracted");
  expect(
    (await expectJson(await send(ada, "POST", `${item}/erase`, { eventId: randomUUID() }), 201, RoomEvent)).type,
  ).toBe("memory.erased");
  const history = await expectJson(await send(ada, "GET", `${item}/history`), 200, MemoryHistoryResponse);
  expect(history.items.map((each) => [each.statement, each.erased])).toEqual([["", true]]);

  expect(await (await send(ada, "PUT", `${memory}/settings`, { enabled: false })).json()).toEqual({ enabled: false });
  expect((await expectJson(await mark(bea, "Hiring is paused until March"), 409, Problem)).code).toBe("memory_off");
});

// fails if: someone of another workspace learns the Room or its memory exists
it("a person of another workspace gets 404 for every memory route", async () => {
  const { deps, ada, send, memory, mark } = await scenario();
  const first = await expectJson(await mark(ada, LAUNCH), 201, RoomEvent);
  if (first.type !== "memory.confirmed") throw new Error(first.type);
  const eve = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@globex.test", name: "Eve" }, "Globex");
  const item = `${memory}/${first.payload.memoryId}`;

  const answers = [
    await send(eve, "GET", memory),
    await mark(eve, "Hiring is paused until March"),
    await send(eve, "GET", `${item}/history`),
    await send(eve, "POST", `${item}/forget`, { eventId: randomUUID() }),
    await send(eve, "POST", `${item}/contest`, { eventId: randomUUID() }),
    await send(eve, "POST", `${item}/erase`, { eventId: randomUUID() }),
    await send(eve, "PUT", `${memory}/settings`, { enabled: false }),
  ];
  expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
  for (const answer of answers) expect(Problem.parse(await answer.json()).code).toBe("not_found");
});

// fails if: contesting requires alternative text or leaves the item usable instead of suspended
it("a member contests without writing a correction and sees the suspended item and reprocessing request", async () => {
  const { ada, bea, send, memory, mark } = await scenario();
  const marked = await expectJson(await mark(ada, LAUNCH), 201, RoomEvent);
  if (marked.type !== "memory.confirmed") throw new Error(marked.type);
  const response = await send(bea, "POST", `${memory}/${marked.payload.memoryId}/contest`, { eventId: randomUUID() });
  expect(response.status).toBe(201);
  const contested = RoomEvent.parse(await response.json());
  expect(contested.type).toBe("memory.contested");
  expect(JSON.stringify(contested)).not.toContain(LAUNCH);
  const panel = await expectJson(await send(bea, "GET", memory), 200, RoomMemoryResponse);
  expect(panel.items).toMatchObject([{ status: "suspended", contestedBy: toPublicId("user", bea.auth.userId) }]);
  expect(panel.items[0]?.reprocessRequestedAt).toEqual(expect.any(String));
});

// fails if: a workspace shutdown is unavailable, affects another workspace, or hides preserved items from readers
it("only an Owner disables Room memory across the workspace while its items remain readable", async () => {
  const { deps, ada, bea, send, memory, mark } = await scenario();
  await expectJson(await mark(ada, LAUNCH), 201, RoomEvent);
  expect((await send(bea, "PUT", `${memory}/workspace-settings`, { enabled: false })).status).toBe(403);
  expect((await send(ada, "PUT", `${memory}/workspace-settings`, { enabled: false })).status).toBe(200);
  const panel = await expectJson(await send(bea, "GET", memory), 200, RoomMemoryResponse);
  expect(panel).toMatchObject({ enabled: false, roomEnabled: true, workspaceEnabled: false, canChange: false });
  expect(panel.items.map((item) => item.statement)).toEqual([LAUNCH]);
  const other = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@globex.test", name: "Eve" }, "Globex");
  expect((await send(other, "PUT", `${memory}/workspace-settings`, { enabled: true })).status).toBe(404);
  expect((await mark(ada, "Hiring is paused until March")).status).toBe(409);
});

// fails if: the transport attributes a system admission to a user, loses evidence attribution or permits a member to erase it
it("serves automatic evidence with public ids and preserves admin-only erasure after a contest", async () => {
  const { deps, ada, bea, send, memory } = await scenario();
  const roomId = fromPublicId("room", memory.split("/")[2] ?? "");
  if (!roomId) throw new Error("Missing Room id");
  const posted = await postMessage(deps, ada.auth, { roomId, eventId: randomUUID(), text: LAUNCH });
  if (!posted.ok) throw new Error(posted.error.code);
  const seq = posted.value.event.seq;
  expect(
    (
      await admitRoomMemory(
        deps,
        { type: "room_memory", workspaceId: ada.auth.workspaceId, roomId },
        {
          roomId,
          eventId: randomUUID(),
          kind: "decision",
          statement: LAUNCH,
          validFrom: deps.clock.now(),
          processedFromSeq: seq,
          processedThroughSeq: seq,
          evidence: [{ seq, start: 0, end: LAUNCH.length, quote: LAUNCH }],
          extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
          verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
          verdict: "supported",
          validatedAt: deps.clock.now(),
        },
      )
    ).ok,
  ).toBe(true);
  const panel = await expectJson(await send(bea, "GET", memory), 200, RoomMemoryResponse);
  const item = panel.items[0];
  expect(item).toMatchObject({
    confirmedBy: null,
    canErase: false,
    admission: {
      evidence: [{ seq, quote: LAUNCH, author: { type: "user", id: toPublicId("user", ada.auth.userId) } }],
    },
  });
  if (!item) throw new Error("Missing item");
  expect((await send(bea, "POST", `${memory}/${item.memoryId}/erase`, { eventId: randomUUID() })).status).toBe(403);
  expect((await send(bea, "POST", `${memory}/${item.memoryId}/contest`, { eventId: randomUUID() })).status).toBe(201);
  expect((await send(bea, "POST", `${memory}/${item.memoryId}/forget`, { eventId: randomUUID() })).status).toBe(201);
  expect((await send(ada, "POST", `${memory}/${item.memoryId}/erase`, { eventId: randomUUID() })).status).toBe(201);
  const history = await expectJson(
    await send(ada, "GET", `${memory}/${item.memoryId}/history`),
    200,
    MemoryHistoryResponse,
  );
  expect(history.items.map((version) => [version.statement, version.admission, version.erased])).toEqual([
    ["", null, true],
  ]);
  const events = await expectJson(await send(ada, "GET", memory.replace(/memory$/, "events")), 200, RoomEventsResponse);
  expect(events.events.filter((event) => event.type === "memory.admitted")).toMatchObject([
    { author: { type: "system" } },
  ]);
});

// fails if: Undo does not reach the item with its reason and note, or the history does not show who undid it and why
it("Undo on the Memory updated card forgets the item with its reason, shown in its History", async () => {
  const { bea, send, memory, mark } = await scenario();
  const event = await expectJson(await mark(bea, LAUNCH), 201, RoomEvent);
  if (event.type !== "memory.confirmed") throw new Error(event.type);
  const item = `${memory}/${event.payload.memoryId}`;

  const undone = await send(bea, "POST", `${item}/forget`, {
    eventId: randomUUID(),
    reason: "undo",
    note: "Not agreed",
  });

  const retracted = await expectJson(undone, 201, RoomEvent);
  expect(JSON.stringify(retracted)).not.toContain("Not agreed");
  const history = await expectJson(await send(bea, "GET", `${item}/history`), 200, MemoryHistoryResponse);
  expect(history.items.map((version) => [version.status, version.retractedReason, version.retractedNote])).toEqual([
    ["retracted", "undo", "Not agreed"],
  ]);
  expect(history.items[0]?.validTo).not.toBeNull();
});
