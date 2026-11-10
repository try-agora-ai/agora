import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember, createRoom, listRoomEvents, postMessage } from "../rooms/index.ts";
import { admitRoomMemory } from "./admit-room-memory.ts";
import { contestMemory, eraseMemory, forgetMemory } from "./change-memory.ts";
import { markMemory } from "./mark-memory.ts";
import { listRoomMemory, readMemoryHistory } from "./read-memory.ts";

const original = "The launch is scheduled for January tenth";
const correction = "The launch is scheduled for January seventeenth";
async function scenario() {
  let now = new Date("2026-11-10T12:00:00Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const created = await createRoom(deps, owner.auth, { name: "Launch" });
  if (!created.ok) throw Error(created.error.code);
  const roomId = created.value.id;
  const posted = await postMessage(deps, owner.auth, { roomId, eventId: randomUUID(), text: original });
  if (!posted.ok) throw Error(posted.error.code);
  const actor = { type: "room_memory" as const, workspaceId: owner.auth.workspaceId, roomId };
  const input = {
    roomId,
    eventId: randomUUID(),
    kind: "decision" as const,
    statement: original,
    validFrom: new Date("2026-11-01T12:00:00Z"),
    processedFromSeq: posted.value.event.seq,
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: original.length, quote: original }],
    extractor: { model: "extractor", version: "1", configuration: "one" },
    verifier: { model: "verifier", version: "1", configuration: "one" },
    verdict: "supported" as const,
    validatedAt: deps.clock.now(),
  };
  return {
    deps,
    owner,
    roomId,
    actor,
    input,
    setNow: (at: string) => {
      now = new Date(at);
    },
  };
}
// fails if: recording a future correction hides the version that is valid now or applies the correction early
it("retains the currently valid version until a future correction takes effect", async () => {
  const { deps, owner, roomId, actor, input, setNow } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const before = await listRoomMemory(deps, owner.auth, { roomId });
  if (!before.ok || !before.value.items[0]) throw Error("missing item");
  const posted = await postMessage(deps, owner.auth, { roomId, eventId: randomUUID(), text: correction });
  if (!posted.ok) throw Error(posted.error.code);
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: correction,
        supersedesId: before.value.items[0].id,
        validFrom: new Date("2026-12-01T12:00:00Z"),
        processedThroughSeq: posted.value.event.seq,
        evidence: [{ seq: posted.value.event.seq, start: 0, end: correction.length, quote: correction }],
      })
    ).ok,
  ).toBe(true);
  const current = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(current.ok && current.value.items.map((item) => item.statement)).toEqual([original]);
  const panel = await listRoomMemory(deps, owner.auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.statement)).toEqual([original]);
  setNow("2026-12-01T12:00:00Z");
  for (const forContext of [false, true]) {
    const after = await listRoomMemory(deps, owner.auth, { roomId, forContext });
    expect(after.ok && after.value.items.map((item) => item.statement)).toEqual([correction]);
  }
});
// fails if: Forget of an automatic replacement removes a legacy confirmer's route to deleting their chain
it("keeps a forgotten automatic chain reachable for its former human confirmer", async () => {
  const { deps, owner, roomId, actor, input } = await scenario();
  const member = await personIn(
    deps,
    owner.auth.workspaceId,
    { subject: "bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  expect(
    (await addRoomMember(deps, owner.auth, { roomId, eventId: randomUUID(), userId: member.auth.userId }, entryAccess))
      .ok,
  ).toBe(true);
  const human = await markMemory(deps, member.auth, {
    roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: original,
    sourceSeq: input.processedFromSeq,
  });
  if (!human.ok) throw Error(human.error.code);
  const posted = await postMessage(deps, owner.auth, { roomId, eventId: randomUUID(), text: correction });
  if (!posted.ok) throw Error(posted.error.code);
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: correction,
        supersedesId: human.value.memoryId,
        validFrom: deps.clock.now(),
        processedThroughSeq: posted.value.event.seq,
        evidence: [{ seq: posted.value.event.seq, start: 0, end: correction.length, quote: correction }],
      })
    ).ok,
  ).toBe(true);
  const before = await listRoomMemory(deps, member.auth, { roomId });
  if (!before.ok || !before.value.items[0]) throw Error("missing automatic item");
  const currentId = before.value.items[0].id;
  expect((await forgetMemory(deps, owner.auth, { roomId, memoryId: currentId, eventId: randomUUID() })).ok).toBe(true);
  const history = await readMemoryHistory(deps, member.auth, { roomId, memoryId: human.value.memoryId });
  expect(history.ok && history.value.find((item) => item.id === human.value.memoryId)?.canErase).toBe(true);
  const after = await listRoomMemory(deps, member.auth, { roomId });
  expect(after.ok && after.value.forgotten).toHaveLength(1);
  expect(
    (await eraseMemory(deps, member.auth, { roomId, memoryId: human.value.memoryId, eventId: randomUUID() })).ok,
  ).toBe(true);
  const erased = await readMemoryHistory(deps, member.auth, { roomId, memoryId: human.value.memoryId });
  expect(erased.ok && erased.value.map((item) => [item.statement, item.erased])).toEqual([
    ["", true],
    ["", true],
  ]);
});

// fails if: automatic corrections and conflicts change state without an atomic, idempotent lifecycle event
it("records system correction and conflict events atomically without content", async () => {
  const { deps, owner, roomId, actor, input } = await scenario();
  const first = await admitRoomMemory(deps, actor, input);
  if (!first.ok || first.value.event.type !== "memory.admitted") throw Error("missing admission");
  const corrected = {
    ...input,
    eventId: randomUUID(),
    statement: correction,
    supersedesId: first.value.event.payload.memoryId,
  };
  const second = await admitRoomMemory(deps, actor, corrected);
  if (!second.ok || second.value.event.type !== "memory.admitted") throw Error("missing correction");
  expect((await admitRoomMemory(deps, actor, corrected)).ok).toBe(true);
  const conflicted = {
    ...input,
    eventId: randomUUID(),
    statement: "The launch schedule is explicitly disputed",
    conflictWithId: second.value.event.payload.memoryId,
  };
  expect((await admitRoomMemory(deps, actor, conflicted)).ok).toBe(true);
  expect((await admitRoomMemory(deps, actor, conflicted)).ok).toBe(true);
  const log = await listRoomEvents(deps, owner.auth, { roomId, limit: 50 });
  const events = log.ok ? log.value.events.filter((event) => event.type.startsWith("memory.")) : [];
  expect(events.map((event) => event.type)).toEqual([
    "memory.admitted",
    "memory.admitted",
    "memory.superseded",
    "memory.admitted",
    "memory.conflicted",
    "memory.conflicted",
  ]);
  expect(events.every((event) => event.author.type === "system")).toBe(true);
  expect(JSON.stringify(events)).not.toContain(original);
  expect(JSON.stringify(events)).not.toContain(correction);
});

// fails if: acting on the version valid today fails or allows a scheduled replacement to resurrect an invalidated chain
it.each(["forget", "contest"])(
  "%s of the currently valid version invalidates its scheduled chain",
  async (operation) => {
    const { deps, owner, roomId, actor, input, setNow } = await scenario();
    const first = await admitRoomMemory(deps, actor, input);
    if (!first.ok || first.value.event.type !== "memory.admitted") throw Error("missing item");
    expect(
      (
        await admitRoomMemory(deps, actor, {
          ...input,
          eventId: randomUUID(),
          statement: correction,
          supersedesId: first.value.event.payload.memoryId,
          validFrom: new Date("2026-12-01T12:00:00Z"),
        })
      ).ok,
    ).toBe(true);
    const current = await listRoomMemory(deps, owner.auth, { roomId });
    if (!current.ok || !current.value.items[0]) throw Error("missing current item");
    expect(current.value.items[0].statement).toBe(original);
    const change = operation === "forget" ? forgetMemory : contestMemory;
    expect(
      (await change(deps, owner.auth, { roomId, memoryId: current.value.items[0].id, eventId: randomUUID() })).ok,
    ).toBe(true);
    for (const at of ["2026-11-10T12:00:00Z", "2026-12-01T12:00:00Z"]) {
      setNow(at);
      const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
      expect(context.ok && context.value.items).toEqual([]);
    }
  },
);
