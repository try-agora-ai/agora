import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createCollection } from "../library/index.ts";
import { createRoom, postMessage } from "../rooms/index.ts";
import { admitRoomMemory, type MemorySystemActor } from "./admit-room-memory.ts";
import { generateCollectionDigest, readCollectionDigests } from "./collection-digest.ts";
import { configureMemoryPropagation } from "./propagate-memory.ts";

async function scenario() {
  let now = new Date("2026-11-10T12:00:00Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const room = await createRoom(deps, auth, { name: "Launch" });
  const collection = await createCollection(deps, auth, { name: "Launch decisions", items: [] });
  if (!room.ok || !collection.ok) throw new Error("Missing scenario");
  const roomId = room.value.id;
  const collectionId = collection.value.id;
  const actor: MemorySystemActor = { type: "room_memory", workspaceId: auth.workspaceId, roomId };
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
  async function admit(statement = "We launch the beta on 10 January", supersedesId?: string) {
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: statement });
    if (!posted.ok) throw new Error(posted.error.code);
    const result = await admitRoomMemory(deps, actor, {
      roomId,
      eventId: randomUUID(),
      kind: "decision",
      statement,
      validFrom: now,
      ...(supersedesId && { supersedesId }),
      processedFromSeq: 1,
      processedThroughSeq: posted.value.event.seq,
      evidence: [{ seq: posted.value.event.seq, start: 0, end: statement.length, quote: statement }],
      extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
      verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
      verdict: "supported",
      validatedAt: now,
    });
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
  }
  return {
    deps,
    auth,
    roomId,
    collectionId,
    admit,
    at: (date: string) => {
      now = new Date(date);
    },
  };
}

// fails if: the weekly digest requires editorial approval or loses the automatic decision's pinned evidence
it("generates the completed week's automatic decisions with pinned source versions and retries once", async () => {
  const { deps, auth, collectionId, admit, at } = await scenario();
  await admit();
  at("2026-11-16T12:00:00Z");
  expect(await generateCollectionDigest(deps, auth, collectionId)).toEqual({ ok: true, value: { generated: true } });
  const read = await readCollectionDigests(deps, auth, { collectionId });
  expect(
    read.ok &&
      read.value.map((digest) => [
        digest.weekStart,
        digest.entries.map((entry) => [entry.kind, entry.memory?.statement]),
      ]),
  ).toEqual([["2026-11-09T00:00:00.000Z", [["added", "We launch the beta on 10 January"]]]]);
  expect(read.ok && read.value[0]?.entries[0]?.memory?.sources).toMatchObject([{ seq: 1 }]);
  expect(read.ok && read.value[0]?.entries[0]?.memory?.memoryVersionId).toEqual(expect.any(String));
  expect(await generateCollectionDigest(deps, auth, collectionId)).toEqual({ ok: true, value: { generated: false } });
});

// fails if: a withdrawn item is omitted from the week's changes or its old statement is repeated
it("shows an authorized withdrawal without reexposing the withdrawn content", async () => {
  const { deps, auth, roomId, collectionId, admit, at } = await scenario();
  await admit();
  const { readCollectionMemory } = await import("./read-derived-memory.ts");
  const before = await readCollectionMemory(deps, auth, { collectionId });
  if (!before.ok || !before.value[0]) throw new Error("Missing source");
  const { forgetMemory } = await import("./change-memory.ts");
  expect(
    (await forgetMemory(deps, auth, { roomId, memoryId: before.value[0].memoryVersionId, eventId: randomUUID() })).ok,
  ).toBe(true);
  at("2026-11-16T12:00:00Z");
  expect((await generateCollectionDigest(deps, auth, collectionId)).value.generated).toBe(true);
  const read = await readCollectionDigests(deps, auth, { collectionId });
  expect(read.ok && read.value.map((digest) => digest.entries.map((entry) => [entry.kind, entry.memory]))).toEqual([
    [["withdrawn", null]],
  ]);
  expect(JSON.stringify(read)).not.toContain("We launch the beta");
});

// fails if: an old digest, search or pinned-week citation serves source content after an exception
it.each(["contest", "erase", "retract"] as const)(
  "%s invalidates generated digest content before its next read",
  async (action) => {
    const { deps, auth, roomId, collectionId, admit, at } = await scenario();
    await admit();
    at("2026-11-16T12:00:00Z");
    await generateCollectionDigest(deps, auth, collectionId);
    const before = await readCollectionDigests(deps, auth, { collectionId });
    const memoryId = before.ok && before.value[0]?.entries[0]?.memory?.memoryVersionId;
    if (!memoryId) throw new Error("Missing pinned memory");
    const { contestMemory, eraseMemory, forgetMemory } = await import("./change-memory.ts");
    expect(
      (
        await { contest: contestMemory, erase: eraseMemory, retract: forgetMemory }[action](deps, auth, {
          roomId,
          memoryId,
          eventId: randomUUID(),
        })
      ).ok,
    ).toBe(true);
    for (const query of [undefined, "beta"]) {
      const read = await readCollectionDigests(deps, auth, { collectionId, ...(query && { query }) });
      expect(read.ok && read.value).toEqual([]);
    }
    const cite = await readCollectionDigests(deps, auth, { collectionId, weekStart: "2026-11-09T00:00:00.000Z" });
    expect(cite.ok || cite.error.code).toBe("memory_not_found");
    expect(JSON.stringify(deps.logger.lines)).not.toContain("We launch the beta");
  },
);

// fails if: a replacement is counted as a new decision, or an old week's version returns after replacement
it("classifies a replacement and invalidates the original week's pinned version", async () => {
  const { deps, auth, collectionId, admit, at } = await scenario();
  await admit();
  at("2026-11-16T12:00:00Z");
  await generateCollectionDigest(deps, auth, collectionId);
  const first = await readCollectionDigests(deps, auth, { collectionId });
  const memoryId = first.ok && first.value[0]?.entries[0]?.memory?.memoryVersionId;
  if (!memoryId) throw new Error("Missing first version");
  await admit("We launch the beta on 17 January", memoryId);
  at("2026-11-23T12:00:00Z");
  await generateCollectionDigest(deps, auth, collectionId);
  const read = await readCollectionDigests(deps, auth, { collectionId });
  expect(
    read.ok &&
      read.value.map((digest) => [
        digest.weekStart,
        digest.entries.map((entry) => [entry.kind, entry.memory?.statement]),
      ]),
  ).toEqual([["2026-11-16T00:00:00.000Z", [["superseded", "We launch the beta on 17 January"]]]]);
});

// fails if: a requester sees another workspace/Collection or a new destination reader widens old digest distribution
it("isolates workspaces and Collections and refuses readers outside any source", async () => {
  const { deps, auth, collectionId, admit, at } = await scenario();
  await admit();
  at("2026-11-16T12:00:00Z");
  await generateCollectionDigest(deps, auth, collectionId);
  const other = await ownerOfNewWorkspace(deps, { subject: "foreign", email: "foreign@else.test", name: "Foreign" });
  const hidden = await readCollectionDigests(deps, other.auth, { collectionId });
  expect(hidden.ok || hidden.error.code).toBe("collection_not_found");
  const next = await createCollection(deps, auth, { name: "Unrelated", items: [] });
  if (!next.ok) throw new Error(next.error.code);
  expect(await readCollectionDigests(deps, auth, { collectionId: next.value.id })).toEqual({ ok: true, value: [] });
  const { personIn } = await import("../../testing/people.ts");
  const { grantAccess } = await import("../library/index.ts");
  const { auth: outsider } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "outsider", email: "outsider@acme.test", name: "Outsider" },
    "member",
  );
  expect((await grantAccess(deps, auth, { collectionId, userId: outsider.userId })).ok).toBe(true);
  for (const reader of [auth, outsider])
    expect(await readCollectionDigests(deps, reader, { collectionId })).toEqual({ ok: true, value: [] });
});

// fails if: revocation at an intermediate Collection or Room leaves an already generated digest readable
it.each(["room", "collection"] as const)("revoking %s access hides a descendant digest", async (source) => {
  const { deps, auth, roomId, collectionId, admit, at } = await scenario();
  const { personIn } = await import("../../testing/people.ts");
  const { addRoomMember, removeRoomMember } = await import("../rooms/index.ts");
  const { entryAccess, grantAccess, revokeAccess } = await import("../library/index.ts");
  const { auth: reader } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "reader", email: "reader@acme.test", name: "Reader" },
    "member",
  );
  expect(
    (await addRoomMember(deps, auth, { roomId, userId: reader.userId, eventId: randomUUID() }, entryAccess)).ok,
  ).toBe(true);
  const next = await createCollection(deps, auth, { name: "Company decisions", items: [] });
  if (!next.ok) throw new Error(next.error.code);
  for (const id of [collectionId, next.value.id])
    expect((await grantAccess(deps, auth, { collectionId: id, userId: reader.userId })).ok).toBe(true);
  expect(
    (
      await configureMemoryPropagation(deps, auth, {
        roomId,
        collectionId: next.value.id,
        viaCollectionId: collectionId,
      })
    ).ok,
  ).toBe(true);
  await admit();
  at("2026-11-16T12:00:00Z");
  await generateCollectionDigest(deps, auth, next.value.id);
  const before = await readCollectionDigests(deps, reader, { collectionId: next.value.id });
  expect(before.ok && before.value.length).toBe(1);
  if (source === "room")
    expect((await removeRoomMember(deps, auth, { roomId, userId: reader.userId, eventId: randomUUID() })).ok).toBe(
      true,
    );
  else expect((await revokeAccess(deps, auth, { collectionId, userId: reader.userId })).ok).toBe(true);
  expect(await readCollectionDigests(deps, reader, { collectionId: next.value.id })).toEqual({ ok: true, value: [] });
});

// fails if: empty weeks create documents, concurrent runs duplicate a week, or the thirteenth keeps older refs
it("omits empty weeks, serializes retries and retains the latest twelve populated weeks", async () => {
  const { deps, auth, roomId, collectionId, admit, at } = await scenario();
  at("2026-11-16T12:00:00Z");
  expect(await generateCollectionDigest(deps, auth, collectionId)).toEqual({ ok: true, value: { generated: false } });
  expect(await readCollectionDigests(deps, auth, { collectionId })).toEqual({ ok: true, value: [] });
  const { generateDueCollectionDigests } = await import("./collection-digest.ts");
  for (let week = 0; week < 13; week++) {
    at(new Date(Date.UTC(2026, 10, 16 + week * 7, 12)).toISOString());
    await admit(`We approve release number ${week + 1} for launch`);
    at(new Date(Date.UTC(2026, 10, 23 + week * 7, 12)).toISOString());
    await generateDueCollectionDigests(deps);
  }
  expect(
    (
      await Promise.all([
        generateCollectionDigest(deps, auth, collectionId),
        generateCollectionDigest(deps, auth, collectionId),
      ])
    ).map((result) => result.value.generated),
  ).toEqual([false, false]);
  const read = await readCollectionDigests(deps, auth, { collectionId });
  expect(read.ok && read.value.length).toBe(12);
  expect(read.ok && read.value.at(-1)?.weekStart).toBe("2026-11-23T00:00:00.000Z");
  const old = await readCollectionDigests(deps, auth, { collectionId, weekStart: "2026-11-16T00:00:00.000Z" });
  expect(old.ok || old.error.code).toBe("memory_not_found");
  const { listRoomEvents } = await import("../rooms/index.ts");
  const events = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  expect(events.ok && events.value.events.filter((event) => event.type === "message.posted").length).toBe(13);
});

// fails if: concurrent weekly runs create two digests or publish an incomplete week
it("publishes one completed week under concurrent schedules", async () => {
  const { deps, auth, collectionId, admit, at } = await scenario();
  await admit();
  expect(await generateCollectionDigest(deps, auth, collectionId)).toEqual({ ok: true, value: { generated: false } });
  at("2026-11-16T00:00:00Z");
  const generated = await Promise.all([
    generateCollectionDigest(deps, auth, collectionId),
    generateCollectionDigest(deps, auth, collectionId),
  ]);
  expect(generated.map((result) => result.value.generated).sort()).toEqual([false, true]);
  const read = await readCollectionDigests(deps, auth, { collectionId });
  expect(read.ok && read.value.length).toBe(1);
});
