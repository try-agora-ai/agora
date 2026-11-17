import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember, createRoom, listRoomEvents, postMessage } from "../rooms/index.ts";
import { forgetMemory } from "./change-memory.ts";
import { markMemory } from "./mark-memory.ts";
import { listRoomMemory, readMemoryHistory } from "./read-memory.ts";

const LAUNCH = "We launch the beta on 10 January";
const WHY = "Zanzibar only floated it, never agreed";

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
  await addRoomMember(deps, ada.auth, { roomId, eventId: randomUUID(), userId: bea.auth.userId }, entryAccess);
  const posted = await postMessage(deps, ada.auth, { roomId, eventId: randomUUID(), text: "Let's launch on 10 Jan" });
  if (!posted.ok) throw new Error(posted.error.code);
  const marked = await markMemory(deps, ada.auth, {
    roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: LAUNCH,
    sourceSeq: posted.value.event.seq,
  });
  if (!marked.ok) throw new Error(marked.error.code);
  return { deps, ada: ada.auth, bea: bea.auth, roomId, memoryId: marked.value.memoryId };
}

// fails if: Undo deletes the item, leaves its validity open, or loses who undid it and why
it("Undo invalidates the item as of now, with who and why, and keeps it in the history", async () => {
  const { deps, bea, roomId, memoryId } = await scenario();

  const undone = await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId, reason: "undo", note: WHY });

  expect(undone.ok).toBe(true);
  const history = await readMemoryHistory(deps, bea, { roomId, memoryId });
  if (!history.ok) throw new Error(history.error.code);
  expect(
    history.value.map((version) => ({
      status: version.status,
      validTo: version.validTo?.toISOString(),
      retractedBy: version.retractedBy,
      retractedReason: version.retractedReason,
      retractedNote: version.retractedNote,
      statement: version.statement,
    })),
  ).toEqual([
    {
      status: "retracted",
      validTo: "2026-01-01T00:00:00.000Z",
      retractedBy: bea.userId,
      retractedReason: "undo",
      retractedNote: WHY,
      statement: LAUNCH,
    },
  ]);
  const memory = await listRoomMemory(deps, bea, { roomId });
  expect(memory.ok && memory.value.items).toEqual([]);
});

// fails if: the reason's note enters the Room's log or the logs
it("the note of an Undo stays on the item, never in the event nor the logs", async () => {
  const { deps, bea, roomId, memoryId } = await scenario();

  await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId, reason: "wrong", note: WHY });

  const log = await listRoomEvents(deps, bea, { roomId, limit: 50 });
  const event = log.ok ? log.value.events.find((each) => each.type === "memory.retracted") : undefined;
  expect(event?.payload).toEqual({ memoryId, kind: "decision" });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Zanzibar");
});

// fails if: Forget without a reason starts to close the validity, which only an Undo does
it("Forget without a reason keeps the validity it had", async () => {
  const { deps, bea, roomId, memoryId } = await scenario();

  await forgetMemory(deps, bea, { roomId, eventId: randomUUID(), memoryId });

  const history = await readMemoryHistory(deps, bea, { roomId, memoryId });
  expect(history.ok && history.value.map((version) => [version.validTo, version.retractedReason])).toEqual([
    [null, null],
  ]);
});

// fails if: a person of another workspace undoes the item
it("a person of another workspace cannot undo the item", async () => {
  const { deps, ada, roomId, memoryId } = await scenario();
  const linus = await ownerOfNewWorkspace(deps, { subject: "linus", email: "linus@globex.test", name: "Linus" });

  const refused = await forgetMemory(deps, linus.auth, { roomId, eventId: randomUUID(), memoryId, reason: "undo" });

  expect(refused).toEqual({ ok: false, error: { code: "room_not_found" } });
  const memory = await listRoomMemory(deps, ada, { roomId });
  expect(memory.ok && memory.value.items.map((item) => item.status)).toEqual(["active"]);
});
