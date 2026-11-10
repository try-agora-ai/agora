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

// fails if: verified reprocessing of a future successor revives the version that was actually contested
it("does not resurrect the contested current version after scheduling a further verified replacement", async () => {
  const { deps, owner, roomId, actor, input } = await scenario();
  const first = await admitRoomMemory(deps, actor, input);
  if (!first.ok || first.value.event.type !== "memory.admitted") throw Error("missing original");
  const originalId = first.value.event.payload.memoryId;
  const sourceB = await postMessage(deps, owner.auth, { roomId, eventId: randomUUID(), text: correction });
  if (!sourceB.ok) throw Error(sourceB.error.code);
  const second = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: correction,
    validFrom: new Date("2026-12-01T12:00:00Z"),
    supersedesId: originalId,
    processedThroughSeq: sourceB.value.event.seq,
    evidence: [{ seq: sourceB.value.event.seq, start: 0, end: correction.length, quote: correction }],
  });
  if (!second.ok || second.value.event.type !== "memory.admitted") throw Error("missing future correction");
  const { contestMemory } = await import("./change-memory.ts");
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId: originalId, eventId: randomUUID() })).ok).toBe(
    true,
  );
  const suspended = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(suspended.ok && suspended.value.items).toEqual([]);
  const latestText = "The launch is scheduled for January twenty fourth";
  const sourceC = await postMessage(deps, owner.auth, { roomId, eventId: randomUUID(), text: latestText });
  if (!sourceC.ok) throw Error(sourceC.error.code);
  const third = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: latestText,
    validFrom: new Date("2027-01-01T12:00:00Z"),
    supersedesId: second.value.event.payload.memoryId,
    processedThroughSeq: sourceC.value.event.seq,
    evidence: [{ seq: sourceC.value.event.seq, start: 0, end: latestText.length, quote: latestText }],
  });
  expect(third.ok).toBe(true);
  const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
});

async function pendingPair() {
  const state = await scenario();
  const first = await admitRoomMemory(state.deps, state.actor, state.input);
  if (!first.ok || first.value.event.type !== "memory.admitted") throw Error("missing original");
  const firstId = first.value.event.payload.memoryId;
  const second = await admitRoomMemory(state.deps, state.actor, {
    ...state.input,
    eventId: randomUUID(),
    statement: correction,
    validFrom: new Date("2026-12-01T12:00:00Z"),
    supersedesId: firstId,
  });
  if (!second.ok || second.value.event.type !== "memory.admitted") throw Error("missing successor");
  return { ...state, firstId, secondId: second.value.event.payload.memoryId };
}

// fails if: an expired contested predecessor stays in the panel with actions that return memory_not_found
it.each(["contest", "forget"])(
  "hides an expired contested version and keeps %s usable on its successor",
  async (operation) => {
    const { deps, owner, roomId, firstId, secondId, setNow } = await pendingPair();
    expect((await contestMemory(deps, owner.auth, { roomId, memoryId: firstId, eventId: randomUUID() })).ok).toBe(true);
    const before = await listRoomMemory(deps, owner.auth, { roomId });
    expect(before.ok && before.value.items.map((item) => item.id)).toEqual([firstId]);
    setNow("2026-12-01T12:00:00Z");
    const panel = await listRoomMemory(deps, owner.auth, { roomId });
    expect(panel.ok && panel.value.items.map((item) => [item.id, item.status])).toEqual([[secondId, "suspended"]]);
    const history = await readMemoryHistory(deps, owner.auth, { roomId, memoryId: secondId });
    expect(history.ok && history.value.find((item) => item.id === firstId)?.contestedBy).toBe(owner.auth.userId);
    const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
    expect(context.ok && context.value.items).toEqual([]);
    const outsider = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@other.test", name: "Eve" });
    expect(await listRoomMemory(deps, outsider.auth, { roomId })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    const change = operation === "contest" ? contestMemory : forgetMemory;
    expect(await change(deps, outsider.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    expect((await change(deps, owner.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).ok).toBe(true);
  },
);

// fails if: the panel replaces the person's contested text with the unstarted correction's text
it("keeps the actual contested version visible and records its suspension provenance", async () => {
  const { deps, owner, roomId, firstId } = await pendingPair();
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId: firstId, eventId: randomUUID() })).ok).toBe(true);
  const panel = await listRoomMemory(deps, owner.auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => [item.id, item.statement, item.status])).toEqual([
    [firstId, original, "suspended"],
  ]);
  const history = await readMemoryHistory(deps, owner.auth, { roomId, memoryId: firstId });
  expect(history.ok && history.value.find((item) => item.id === firstId)?.contestedBy).toBe(owner.auth.userId);
});

// fails if: contesting an already suspended version or its predecessor overwrites the first contest's provenance
it("preserves each version's first contest when its predecessor and the same version are contested again", async () => {
  const { deps, owner, roomId, firstId, secondId, setNow } = await pendingPair();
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
  expect((await contestMemory(deps, member.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).ok).toBe(true);
  setNow("2026-11-10T13:00:00Z");
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId: firstId, eventId: randomUUID() })).ok).toBe(true);
  const afterPredecessor = await readMemoryHistory(deps, owner.auth, { roomId, memoryId: secondId });
  expect(afterPredecessor.ok && afterPredecessor.value[0]).toMatchObject({
    id: secondId,
    contestedBy: member.auth.userId,
    contestedAt: new Date("2026-11-10T12:00:00Z"),
    contestedVersionId: secondId,
  });
  setNow("2026-11-10T14:00:00Z");
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).ok).toBe(true);
  const outsider = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@other.test", name: "Eve" });
  expect(await contestMemory(deps, outsider.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await readMemoryHistory(deps, outsider.auth, { roomId, memoryId: secondId })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  const history = await readMemoryHistory(deps, owner.auth, { roomId, memoryId: secondId });
  expect(
    history.ok &&
      history.value.map(({ id, contestedBy, contestedAt, contestedVersionId }) => ({
        id,
        contestedBy,
        contestedAt,
        contestedVersionId,
      })),
  ).toEqual([
    {
      id: secondId,
      contestedBy: member.auth.userId,
      contestedAt: new Date("2026-11-10T12:00:00Z"),
      contestedVersionId: secondId,
    },
    {
      id: firstId,
      contestedBy: owner.auth.userId,
      contestedAt: new Date("2026-11-10T13:00:00Z"),
      contestedVersionId: firstId,
    },
  ]);
  const panel = await listRoomMemory(deps, owner.auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => [item.id, item.status])).toEqual([
    [firstId, "suspended"],
    [secondId, "suspended"],
  ]);
  const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
  const events = await listRoomEvents(deps, owner.auth, { roomId, limit: 50 });
  expect(
    events.ok && events.value.events.filter((event) => event.type === "memory.contested").map((event) => event.author),
  ).toEqual([
    { type: "user", id: member.auth.userId },
    { type: "user", id: owner.auth.userId },
    { type: "user", id: owner.auth.userId },
  ]);
});

// fails if: Forget cannot reach a contested projected version, or a scheduled descendant returns after Forget
it.each(["current", "future"])("contesting then forgetting the %s version retires the chain", async (target) => {
  const { deps, owner, roomId, firstId, secondId, setNow } = await pendingPair();
  const memoryId = target === "current" ? firstId : secondId;
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId, eventId: randomUUID() })).ok).toBe(true);
  expect((await forgetMemory(deps, owner.auth, { roomId, memoryId, eventId: randomUUID() })).ok).toBe(true);
  for (const at of ["2026-11-10T12:00:00Z", "2026-12-01T12:00:00Z"]) {
    setNow(at);
    for (const forContext of [false, true]) {
      const read = await listRoomMemory(deps, owner.auth, { roomId, forContext });
      expect(read.ok && read.value.items).toEqual([]);
    }
  }
});

// fails if: contesting only the future version falsely marks or withdraws the independently valid predecessor
it("contesting a future version preserves the uncontested current version until its own validity ends", async () => {
  const { deps, owner, roomId, firstId, secondId, setNow } = await pendingPair();
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).ok).toBe(true);
  const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(context.ok && context.value.items.map((item) => item.statement)).toEqual([original]);
  const panel = await listRoomMemory(deps, owner.auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => [item.statement, item.status])).toEqual([
    [original, "active"],
    [correction, "suspended"],
  ]);
  const history = await readMemoryHistory(deps, owner.auth, { roomId, memoryId: firstId });
  expect(history.ok && history.value.find((item) => item.id === firstId)?.contestedAt).toBeNull();
  setNow("2026-12-01T12:00:00Z");
  const after = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(after.ok && after.value.items).toEqual([]);
});

// fails if: two pending replacements skip a validity interval, or contest fails to invalidate pending descendants
it.each([false, true])("two future corrections respect every interval (contested: %s)", async (contested) => {
  const { deps, owner, roomId, actor, input, firstId, secondId, setNow } = await pendingPair();
  const next = "The launch is scheduled for January twenty fourth";
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: next,
        validFrom: new Date("2027-01-01T12:00:00Z"),
        supersedesId: secondId,
      })
    ).ok,
  ).toBe(true);
  if (contested)
    expect((await contestMemory(deps, owner.auth, { roomId, memoryId: firstId, eventId: randomUUID() })).ok).toBe(true);
  const expected = contested ? [[], [], []] : [[original], [correction], [next]];
  const dates = ["2026-11-10T12:00:00Z", "2026-12-01T12:00:00Z", "2027-01-01T12:00:00Z"];
  for (let index = 0; index < dates.length; index++) {
    setNow(dates[index] ?? "");
    const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
    expect(context.ok && context.value.items.map((item) => item.statement)).toEqual(expected[index]);
  }
});

// fails if: a later correction lengthens an earlier validTo and resurrects an expired statement
it("superseding only shortens an existing validity bound", async () => {
  const { deps, owner, roomId, actor, input, setNow } = await scenario();
  const first = await admitRoomMemory(deps, actor, { ...input, validTo: new Date("2026-11-15T12:00:00Z") });
  if (!first.ok || first.value.event.type !== "memory.admitted") throw Error("missing original");
  const memoryId = first.value.event.payload.memoryId;
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: correction,
        validFrom: new Date("2026-12-01T12:00:00Z"),
        supersedesId: memoryId,
      })
    ).ok,
  ).toBe(true);
  const history = await readMemoryHistory(deps, owner.auth, { roomId, memoryId });
  expect(history.ok && history.value.find((item) => item.id === memoryId)?.validTo).toEqual(
    new Date("2026-11-15T12:00:00Z"),
  );
  setNow("2026-11-20T12:00:00Z");
  for (const forContext of [false, true]) {
    const read = await listRoomMemory(deps, owner.auth, { roomId, forContext });
    expect(read.ok && read.value.items).toEqual([]);
  }
});

// fails if: a pending intermediate version cannot be contested or its scheduled descendants escape invalidation
it("contests an intermediate future version without invalidating its uncontested predecessor", async () => {
  const { deps, owner, roomId, actor, input, firstId, secondId, setNow } = await pendingPair();
  const third = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: "The launch is scheduled for January twenty fourth",
    supersedesId: secondId,
    validFrom: new Date("2027-01-01T12:00:00Z"),
  });
  expect(third.ok).toBe(true);
  expect((await contestMemory(deps, owner.auth, { roomId, memoryId: secondId, eventId: randomUUID() })).ok).toBe(true);
  const panel = await listRoomMemory(deps, owner.auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => [item.statement, item.status])).toEqual([
    [original, "active"],
    [correction, "suspended"],
  ]);
  const before = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
  expect(before.ok && before.value.items.map((item) => item.statement)).toEqual([original]);
  for (const date of ["2026-12-01T12:00:00Z", "2027-01-01T12:00:00Z"]) {
    setNow(date);
    const context = await listRoomMemory(deps, owner.auth, { roomId, forContext: true });
    expect(context.ok && context.value.items).toEqual([]);
  }
  const history = await readMemoryHistory(deps, owner.auth, { roomId, memoryId: firstId });
  expect(history.ok && history.value.find((item) => item.id === firstId)?.contestedAt).toBeNull();
  expect(history.ok && history.value.slice(0, 2).map((item) => item.contestedVersionId)).toEqual([secondId, secondId]);
});
