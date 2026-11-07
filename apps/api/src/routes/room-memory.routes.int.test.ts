import { randomUUID } from "node:crypto";
import {
  MemoryHistoryResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomMemoryResponse,
  toPublicId,
} from "@agora/contracts";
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
    await send(eve, "POST", `${item}/erase`, { eventId: randomUUID() }),
    await send(eve, "PUT", `${memory}/settings`, { enabled: false }),
  ];
  expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404, 404]);
  for (const answer of answers) expect(Problem.parse(await answer.json()).code).toBe("not_found");
});
