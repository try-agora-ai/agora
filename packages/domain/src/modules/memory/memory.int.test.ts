import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { uuidv7 } from "../../platform/ids.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import {
  addRoomMember,
  archiveRoom,
  createConversation,
  createRoom,
  getRoom,
  listRoomEvents,
  postMessage,
  removeRoomMember,
} from "../rooms/index.ts";
import { eraseMemory, forgetMemory } from "./change-memory.ts";
import { markMemory, ROOM_MEMORY_CAP } from "./mark-memory.ts";
import { insertConfirmedItem } from "./memory.repo.ts";
import { listRoomMemory, readMemoryHistory } from "./read-memory.ts";
import { setRoomMemory } from "./set-room-memory.ts";
import { statementHash } from "./statement.ts";

const LAUNCH = "We launch the beta on 10 January";

async function scenario() {
  const deps = makeTestDeps();
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const bea = await personIn(
    deps,
    ada.auth.workspaceId,
    { subject: "bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  const room = await createRoom(deps, ada.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const added = await addRoomMember(
    deps,
    ada.auth,
    { roomId, eventId: randomUUID(), userId: bea.auth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const posted = await postMessage(deps, bea.auth, { roomId, eventId: randomUUID(), text: "Let's launch on 10 Jan" });
  if (!posted.ok) throw new Error(posted.error.code);
  const sourceSeq = posted.value.event.seq;
  const mark = (who: typeof ada.auth, statement: string, extra: Partial<Parameters<typeof markMemory>[2]> = {}) =>
    markMemory(deps, who, { roomId, eventId: randomUUID(), kind: "decision", statement, sourceSeq, ...extra });
  return { deps, ada: ada.auth, bea: bea.auth, roomId, sourceSeq, mark };
}

const listed = async (
  deps: ReturnType<typeof makeTestDeps>,
  auth: Parameters<typeof listRoomMemory>[1],
  roomId: string,
) => {
  const read = await listRoomMemory(deps, auth, { roomId });
  if (!read.ok) throw new Error(read.error.code);
  return read.value;
};

// fails if: a mark is not active with who marked it, or its event carries the statement
it("a member marks a decision: it is active, confirmed by them, and the event and the logs carry no text", async () => {
  const { deps, bea, roomId, sourceSeq, mark } = await scenario();
  const marked = await mark(bea, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);

  const memory = await listed(deps, bea, roomId);
  expect(memory.items.map((item) => [item.statement, item.status, item.confirmedBy, item.sourceSeqs])).toEqual([
    [LAUNCH, "active", bea.userId, [sourceSeq]],
  ]);
  expect(memory).toMatchObject({ enabled: true, canChange: true, canManage: false });
  const log = await listRoomEvents(deps, bea, { roomId, limit: 50 });
  const event = log.ok ? log.value.events.find((each) => each.type === "memory.confirmed") : undefined;
  expect(event?.payload).toEqual({ memoryId: marked.value.memoryId, kind: "decision", sourceSeqs: [sourceSeq] });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("beta");
});

// fails if: the same statement, in other case or punctuation, is kept twice
it("marking the same statement twice is refused as a duplicate", async () => {
  const { bea, ada, mark } = await scenario();
  expect((await mark(bea, LAUNCH)).ok).toBe(true);
  const again = await mark(ada, "we launch the BETA on 10 january!");
  expect(again.ok || again.error).toEqual({ code: "duplicate" });
});

// fails if: the database lets the same statement live twice in a Room, when the code's check is passed by
it("the database refuses a second live item with the same statement in the Room", async () => {
  const { deps, ada, roomId, sourceSeq } = await scenario();
  const item = () => ({
    id: uuidv7(new Date()),
    roomId,
    kind: "decision" as const,
    statement: LAUNCH,
    rationale: null,
    statementHash: statementHash(LAUNCH),
    sourceSeqs: [sourceSeq],
    assigneeUserId: null,
    dueAt: null,
    supersedesId: null,
    at: new Date(),
  });
  await deps.db.transaction((tx) => insertConfirmedItem(tx, ada, item()));
  await expect(deps.db.transaction((tx) => insertConfirmedItem(tx, ada, item()))).rejects.toThrow();
});

// fails if: replacing leaves two active items, edits the old one, or the panel loses the chain
it("replacing closes the previous item in the same change and the history shows the chain", async () => {
  const { deps, bea, roomId, mark } = await scenario();
  const first = await mark(bea, LAUNCH);
  if (!first.ok) throw new Error(first.error.code);
  const second = await mark(bea, "We launch the beta on 17 January instead", { supersedesId: first.value.memoryId });
  if (!second.ok) throw new Error(second.error.code);

  expect((await listed(deps, bea, roomId)).items.map((item) => item.statement)).toEqual([
    "We launch the beta on 17 January instead",
  ]);
  const history = await readMemoryHistory(deps, bea, { roomId, memoryId: first.value.memoryId });
  if (!history.ok) throw new Error(history.error.code);
  const [now, before] = history.value;
  expect([now?.status, before?.status, now?.supersedesId, before?.statement]).toEqual([
    "active",
    "superseded",
    first.value.memoryId,
    LAUNCH,
  ]);
  expect(before?.validTo).toEqual(now?.validFrom);
  expect(before?.supersededAt).toEqual(now?.recordedAt);
  expect(second.value.events.map((event) => event.type)).toEqual(["memory.confirmed", "memory.superseded"]);
});

// fails if: an item that is no longer active is replaced, which would fork the chain
it("only the active item of a chain is replaced", async () => {
  const { bea, mark } = await scenario();
  const first = await mark(bea, LAUNCH);
  if (!first.ok) throw new Error(first.error.code);
  expect((await mark(bea, "We launch the beta on 17 January", { supersedesId: first.value.memoryId })).ok).toBe(true);
  const fork = await mark(bea, "We launch the beta on 24 January", { supersedesId: first.value.memoryId });
  expect(fork.ok || fork.error).toEqual({ code: "memory_not_found" });
});

// fails if: a statement that reads like an active one is saved silently instead of offering to replace it
it("a statement alike an active one is offered as a replacement, and kept only when the person says so", async () => {
  const { deps, bea, roomId, mark } = await scenario();
  const first = await mark(bea, LAUNCH);
  if (!first.ok) throw new Error(first.error.code);
  const alike = await mark(bea, "We launch the beta on 11 January");
  expect(alike.ok || alike.error).toEqual({
    code: "possible_duplicate",
    similar: [{ id: first.value.memoryId, statement: LAUNCH }],
  });
  expect((await mark(bea, "We launch the beta on 11 January", { keepSimilar: true })).ok).toBe(true);
  expect((await listed(deps, bea, roomId)).items).toHaveLength(2);
});

// fails if: the 151st active item is accepted
it("the 151st active item of a Room is refused with memory_full", async () => {
  const { deps, ada, roomId, sourceSeq, mark } = await scenario();
  await deps.db.transaction(async (tx) => {
    for (let n = 0; n < ROOM_MEMORY_CAP; n++) {
      const statement = `Decision number ${n} of the launch plan`;
      await insertConfirmedItem(tx, ada, {
        id: uuidv7(new Date()),
        roomId,
        kind: "fact",
        statement,
        rationale: null,
        statementHash: statementHash(statement),
        sourceSeqs: [sourceSeq],
        assigneeUserId: null,
        dueAt: null,
        supersedesId: null,
        at: new Date(),
      });
    }
  });
  const full = await mark(ada, "Hiring is paused until March", { keepSimilar: true });
  expect(full.ok || full.error).toEqual({ code: "memory_full" });
});

// fails if: a statement out of size, with a secret, or pointing at what is not a message of the Room is kept
it.each([
  { statement: "Too short", extra: {}, code: "invalid_statement" },
  { statement: "The staging password: hunter2hunter2", extra: {}, code: "sensitive" },
  { statement: LAUNCH, extra: { sourceSeq: 1 }, code: "message_not_found" },
  { statement: LAUNCH, extra: { kind: "commitment", assigneeUserId: randomUUID() }, code: "assignee_not_found" },
] as const)("refuses a mark with $code", async ({ statement, extra, code }) => {
  const { deps, bea, roomId, mark } = await scenario();
  const refused = await mark(bea, statement, extra);
  expect(refused.ok || refused.error).toEqual({ code });
  expect((await listed(deps, bea, roomId)).items).toEqual([]);
});

// fails if: a commitment loses who took it on and by when
it("a commitment keeps who took it on and by when", async () => {
  const { deps, ada, bea, roomId, mark } = await scenario();
  const dueAt = new Date("2027-01-10T12:00:00.000Z");
  const marked = await mark(ada, "Bea sends the launch checklist", {
    kind: "commitment",
    assigneeUserId: bea.userId,
    dueAt,
  });
  expect(marked.ok).toBe(true);
  const [item] = (await listed(deps, ada, roomId)).items;
  expect([item?.kind, item?.assigneeUserId, item?.dueAt]).toEqual(["commitment", bea.userId, dueAt]);
});

// fails if: resending a mark creates a second item or event
it("resending the same mark returns it without a second item", async () => {
  const { deps, bea, roomId, sourceSeq } = await scenario();
  const input = { roomId, eventId: randomUUID(), kind: "decision" as const, statement: LAUNCH, sourceSeq };
  const first = await markMemory(deps, bea, input);
  const again = await markMemory(deps, bea, input);
  expect([first.ok && first.value.resent, again.ok && again.value.resent]).toEqual([false, true]);
  expect(again.ok && first.ok && again.value.memoryId).toBe(first.ok && first.value.memoryId);
  expect((await listed(deps, bea, roomId)).items).toHaveLength(1);
});

// fails if: Forget deletes the row or leaves the item in the panel, or only who confirmed may forget
it("any active member forgets an item: it leaves the panel and the history shows it existed", async () => {
  const { deps, ada, bea, roomId, mark } = await scenario();
  const marked = await mark(ada, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const forgot = await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId: marked.value.memoryId });
  expect(forgot.ok && forgot.value.event.payload).toEqual({ memoryId: marked.value.memoryId, kind: "decision" });

  expect((await listed(deps, ada, roomId)).items).toEqual([]);
  const history = await readMemoryHistory(deps, ada, { roomId, memoryId: marked.value.memoryId });
  expect(history.ok && history.value.map((item) => [item.status, item.retractedBy, item.statement])).toEqual([
    ["retracted", bea.userId, LAUNCH],
  ]);
  const again = await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId: marked.value.memoryId });
  expect(again.ok || again.error).toEqual({ code: "memory_not_found" });
});

// fails if: Delete permanently leaves the text in any version of the chain, or in the log
it("Delete permanently empties the whole chain, and no event ever had the text", async () => {
  const { deps, bea, roomId, mark } = await scenario();
  const first = await mark(bea, LAUNCH);
  if (!first.ok) throw new Error(first.error.code);
  const second = await mark(bea, "We launch the beta on 17 January", { supersedesId: first.value.memoryId });
  if (!second.ok) throw new Error(second.error.code);

  const erased = await eraseMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId: second.value.memoryId });
  expect(erased.ok).toBe(true);

  const history = await readMemoryHistory(deps, bea, { roomId, memoryId: first.value.memoryId });
  expect(history.ok && history.value.map((item) => [item.statement, item.rationale, item.erased])).toEqual([
    ["", null, true],
    ["", null, true],
  ]);
  expect((await listed(deps, bea, roomId)).items).toEqual([]);
  const log = await listRoomEvents(deps, bea, { roomId, limit: 50 });
  expect(JSON.stringify(log)).not.toMatch(/January/);
  expect(JSON.stringify(deps.logger.lines)).not.toMatch(/January/);
});

// fails if: a member who neither confirmed the item nor is admin deletes it permanently, or the admin cannot
it("Delete permanently is for an admin of the Room or who confirmed the item", async () => {
  const { deps, ada, bea, roomId, mark } = await scenario();
  const marked = await mark(ada, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const input = { roomId, memoryId: marked.value.memoryId };

  const refused = await eraseMemory(deps, bea, { ...input, eventId: randomUUID() });
  expect(refused.ok || refused.error).toEqual({ code: "not_allowed" });
  expect((await listed(deps, bea, roomId)).items.map((item) => [item.statement, item.canErase])).toEqual([
    [LAUNCH, false],
  ]);
  expect((await listed(deps, ada, roomId)).items.map((item) => item.canErase)).toEqual([true]);
  expect((await eraseMemory(deps, ada, { ...input, eventId: randomUUID() })).ok).toBe(true);
});

// fails if: a person of another workspace, or of the workspace but not of the Room, reads or changes the memory
it("someone outside the Room, or of another workspace, gets room_not_found for everything", async () => {
  const { deps, ada, roomId, sourceSeq, mark } = await scenario();
  const marked = await mark(ada, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const other = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@globex.test", name: "Eve" }, "Globex");
  const outsider = await personIn(
    deps,
    ada.workspaceId,
    { subject: "cid", email: "cid@acme.test", name: "Cid" },
    "member",
  );
  const memoryId = marked.value.memoryId;

  for (const auth of [other.auth, outsider.auth]) {
    const results = [
      await listRoomMemory(deps, auth, { roomId }),
      await readMemoryHistory(deps, auth, { roomId, memoryId }),
      await markMemory(deps, auth, {
        roomId,
        eventId: randomUUID(),
        kind: "fact",
        statement: "Hiring is paused",
        sourceSeq,
      }),
      await forgetMemory(deps, auth, { roomId, eventId: randomUUID(), memoryId }),
      await eraseMemory(deps, auth, { roomId, eventId: randomUUID(), memoryId }),
      await setRoomMemory(deps, auth, { roomId, enabled: false }),
    ];
    expect(results.map((result) => result.ok || result.error.code)).toEqual(Array(6).fill("room_not_found"));
  }
  expect((await listed(deps, ada, roomId)).items.map((item) => item.statement)).toEqual([LAUNCH]);
});

// fails if: an item of one Room is read, replaced, forgotten or deleted through another Room
it("an item of Room A never appears nor changes through Room B", async () => {
  const { deps, ada, mark } = await scenario();
  const marked = await mark(ada, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const other = await createRoom(deps, ada, { name: "Hiring" });
  if (!other.ok) throw new Error(other.error.code);
  const roomB = other.value.id;
  const posted = await postMessage(deps, ada, { roomId: roomB, eventId: randomUUID(), text: "Hello" });
  if (!posted.ok) throw new Error(posted.error.code);
  const memoryId = marked.value.memoryId;

  expect((await listed(deps, ada, roomB)).items).toEqual([]);
  const results = [
    await readMemoryHistory(deps, ada, { roomId: roomB, memoryId }),
    await forgetMemory(deps, ada, { roomId: roomB, eventId: randomUUID(), memoryId }),
    await eraseMemory(deps, ada, { roomId: roomB, eventId: randomUUID(), memoryId }),
    await markMemory(deps, ada, {
      roomId: roomB,
      eventId: randomUUID(),
      kind: "decision",
      statement: "We launch the beta on 17 January",
      sourceSeq: posted.value.event.seq,
      supersedesId: memoryId,
    }),
  ];
  expect(results.map((result) => result.ok || result.error.code)).toEqual(Array(4).fill("memory_not_found"));
  // The same statement is not a duplicate in another Room.
  const same = await markMemory(deps, ada, {
    roomId: roomB,
    eventId: randomUUID(),
    kind: "decision",
    statement: LAUNCH,
    sourceSeq: posted.value.event.seq,
  });
  expect(same.ok).toBe(true);
});

// fails if: an Owner who reads the Room without being a member changes its memory, or cannot read it
it("an Owner outside the Room reads its memory but does not change it", async () => {
  const { deps, ada, roomId, mark } = await scenario();
  const marked = await mark(ada, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const owner = await personIn(
    deps,
    ada.workspaceId,
    { subject: "olga", email: "olga@acme.test", name: "Olga" },
    "owner",
  );

  expect(await listed(deps, owner.auth, roomId)).toMatchObject({ canChange: false, canManage: false });
  const forgot = await forgetMemory(deps, owner.auth, {
    roomId,
    eventId: randomUUID(),
    memoryId: marked.value.memoryId,
  });
  expect(forgot.ok || forgot.error).toEqual({ code: "not_a_member" });
});

// fails if: a member who is not admin turns the memory off, or memory off still lets the Room mark and forget
it("an admin turns the Room's memory off: its items stay, read-only", async () => {
  const { deps, ada, bea, roomId, mark } = await scenario();
  const marked = await mark(bea, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const byMember = await setRoomMemory(deps, bea, { roomId, enabled: false });
  expect(byMember.ok || byMember.error).toEqual({ code: "not_allowed" });

  expect((await setRoomMemory(deps, ada, { roomId, enabled: false })).ok).toBe(true);
  const memory = await listed(deps, bea, roomId);
  expect([memory.enabled, memory.canChange, memory.items.map((item) => item.canErase)]).toEqual([
    false,
    false,
    [false],
  ]);
  const refused = [
    await mark(bea, "Hiring is paused until March"),
    await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId: marked.value.memoryId }),
  ];
  expect(refused.map((result) => result.ok || result.error.code)).toEqual(["memory_off", "memory_off"]);
});

// fails if: an archived Room's memory changes
it("an archived Room's memory is read-only", async () => {
  const { deps, ada, roomId, mark } = await scenario();
  expect((await archiveRoom(deps, ada, { roomId, eventId: randomUUID() })).ok).toBe(true);
  const refused = await mark(ada, LAUNCH);
  expect(refused.ok || refused.error).toEqual({ code: "room_archived" });
  const settings = await setRoomMemory(deps, ada, { roomId, enabled: false });
  expect(settings.ok || settings.error).toEqual({ code: "room_archived" });
});

// fails if: a personal conversation, whose owner is its one active member, takes Room memory through the server
it("a personal conversation has no Room memory: marking it answers room_not_found and the Room offers no mark", async () => {
  const { deps, bea } = await scenario();
  const conversation = await createConversation(deps, bea, { title: "Notes" });
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  const posted = await postMessage(deps, bea, { roomId, eventId: randomUUID(), text: "Remember the launch" });
  if (!posted.ok) throw new Error(posted.error.code);

  const marked = await markMemory(deps, bea, {
    roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: LAUNCH,
    sourceSeq: posted.value.event.seq,
  });
  expect(marked.ok || marked.error).toEqual({ code: "room_not_found" });
  const read = await listRoomMemory(deps, bea, { roomId });
  expect(read.ok || read.error).toEqual({ code: "room_not_found" });
  const opened = await getRoom(deps, bea, roomId);
  expect(opened.ok && opened.value.canMarkMemory).toBe(false);
});

// fails if: Forget takes from who confirmed an item, or from the admin, the right to delete it permanently
it("a forgotten item stays listed, for who may delete it permanently, until it is", async () => {
  const { deps, ada, bea, roomId, mark } = await scenario();
  const marked = await mark(ada, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const memoryId = marked.value.memoryId;
  expect((await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId })).ok).toBe(true);

  expect((await listed(deps, ada, roomId)).forgotten.map((item) => [item.statement, item.status])).toEqual([
    [LAUNCH, "retracted"],
  ]);
  expect((await listed(deps, bea, roomId)).forgotten).toEqual([]);
  expect((await eraseMemory(deps, ada, { roomId, eventId: randomUUID(), memoryId })).ok).toBe(true);
  expect((await listed(deps, ada, roomId)).forgotten).toEqual([]);
});

// fails if: two replacements of the same item at once both win, forking the chain
it("two replacements of the same item at once: one replaces it, the other finds it no longer active", async () => {
  const { deps, bea, roomId, mark } = await scenario();
  const first = await mark(bea, LAUNCH);
  if (!first.ok) throw new Error(first.error.code);
  const results = await Promise.all([
    mark(bea, "We launch the beta on 17 January", { supersedesId: first.value.memoryId }),
    mark(bea, "We launch the beta on 24 January", { supersedesId: first.value.memoryId }),
  ]);

  expect(results.map((result) => result.ok || result.error.code).sort()).toEqual(["memory_not_found", true]);
  expect((await listed(deps, bea, roomId)).items).toHaveLength(1);
});

// fails if: the same statement marked twice at once is kept twice
it("the same statement marked twice at once is kept once", async () => {
  const { deps, ada, bea, roomId, mark } = await scenario();
  const results = await Promise.all([mark(ada, LAUNCH), mark(bea, LAUNCH)]);

  expect(results.map((result) => result.ok || result.error.code).sort()).toEqual(["duplicate", true]);
  expect((await listed(deps, bea, roomId)).items).toHaveLength(1);
});

// fails if: a member removed from the Room still reads or changes its memory
it("a member removed from the Room gets room_not_found for its memory", async () => {
  const { deps, ada, bea, roomId, sourceSeq, mark } = await scenario();
  const marked = await mark(bea, LAUNCH);
  if (!marked.ok) throw new Error(marked.error.code);
  const removed = await removeRoomMember(deps, ada, { roomId, eventId: randomUUID(), userId: bea.userId });
  if (!removed.ok) throw new Error(removed.error.code);
  const memoryId = marked.value.memoryId;

  const results = [
    await listRoomMemory(deps, bea, { roomId }),
    await markMemory(deps, bea, {
      roomId,
      eventId: randomUUID(),
      kind: "fact",
      statement: "Hiring is paused",
      sourceSeq,
    }),
    await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId }),
    await eraseMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId }),
  ];
  expect(results.map((result) => result.ok || result.error.code)).toEqual(Array(4).fill("room_not_found"));
});
