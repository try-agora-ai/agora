import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createCollection, entryAccess, grantAccess } from "../library/index.ts";
import { addRoomMember, createRoom, postMessage } from "../rooms/index.ts";
import { type AdmissionInput, admitRoomMemory, type MemorySystemActor } from "./admit-room-memory.ts";
import { configureMemoryPropagation, propagateRoomMemory, readCollectionMemory } from "./propagate-memory.ts";

const STATEMENT = "We launch the beta on 10 January";
async function scenario() {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-11-10T12:00:00Z") } });
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const room = await createRoom(deps, auth, { name: "Launch" });
  const collection = await createCollection(deps, auth, { name: "Launch decisions", items: [] });
  if (!room.ok || !collection.ok) throw new Error("Missing scenario");
  const roomId = room.value.id;
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: STATEMENT });
  if (!posted.ok) throw new Error(posted.error.code);
  const actor: MemorySystemActor = { type: "room_memory", workspaceId: auth.workspaceId, roomId };
  const input: AdmissionInput = {
    roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: STATEMENT,
    validFrom: new Date("2026-11-01T12:00:00Z"),
    processedFromSeq: posted.value.event.seq,
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: STATEMENT.length, quote: STATEMENT }],
    extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
    verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
    verdict: "supported",
    validatedAt: deps.clock.now(),
  };
  return { deps, auth, roomId, collectionId: collection.value.id, actor, input };
}

// fails if: a configured route needs per-item approval, impersonates an admin or loses the human primary author
it("automatically propagates an admitted decision with system operation and original source author", async () => {
  const { deps, auth, roomId, collectionId, actor, input } = await scenario();
  const configured = await configureMemoryPropagation(deps, auth, { roomId, collectionId });
  expect(configured).toMatchObject({ ok: true, value: { configured: true } });
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const read = await readCollectionMemory(deps, auth, { collectionId });
  expect(
    read.ok && read.value.map((item) => [item.statement, item.operationAuthor, item.sources[0]?.authorId]),
  ).toEqual([[STATEMENT, "system", auth.userId]]);
  expect(
    deps.logger.lines
      .filter((line) => line.action === "memory.propagated")
      .map((line) => [line.actorType, line.actorId]),
  ).toEqual([["system", undefined]]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(STATEMENT);
});

// fails if: replacing a decision drops the restricted Collections inherited from earlier versions of its chain
it("a correction retains the primary Collection restrictions of its entire chain", async () => {
  const { deps, auth, roomId, collectionId, actor, input } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const { listRoomMemory } = await import("./read-memory.ts");
  const first = await listRoomMemory(deps, auth, { roomId });
  if (!first.ok || !first.value.items[0]) throw new Error("Missing primary item");
  const original = first.value.items[0].id;
  const origin = await createCollection(deps, auth, { name: "Restricted primary evidence", items: [] });
  if (!origin.ok) throw new Error(origin.error.code);
  // A source attribution fixture, as an existing item obtained from a restricted Collection would carry it.
  await deps.db.$client.query("update memory_item set origin_collection_ids = $1 where workspace_id = $2 and id = $3", [
    [origin.value.id],
    auth.workspaceId,
    original,
  ]);
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
  const { auth: reader } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "reader", email: "reader@acme.test", name: "Reader" },
    "member",
  );
  expect(
    (await addRoomMember(deps, auth, { roomId, userId: reader.userId, eventId: randomUUID() }, entryAccess)).ok,
  ).toBe(true);
  expect((await grantAccess(deps, auth, { collectionId, userId: reader.userId })).ok).toBe(true);
  const correction = "We launch the beta on 17 January";
  const message = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: correction });
  if (!message.ok) throw new Error(message.error.code);
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: correction,
        supersedesId: original,
        processedThroughSeq: message.value.event.seq,
        evidence: [{ seq: message.value.event.seq, start: 0, end: correction.length, quote: correction }],
      })
    ).ok,
  ).toBe(true);
  expect((await propagateRoomMemory(deps, actor)).ok).toBe(true);
  const hidden = await readCollectionMemory(deps, reader, { collectionId });
  expect(hidden.ok && hidden.value).toEqual([]);
});

// fails if: restricted Room memory is distributed to even one destination reader outside the source Room
it("refuses open and group-granted destinations with a reader outside the Room", async () => {
  const { deps, auth, roomId, collectionId } = await scenario();
  const { auth: reader } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "reader", email: "reader@acme.test", name: "Reader" },
    "member",
  );
  const { createGroup, addGroupMember, grantGroupAccess } = await import("../library/index.ts");
  const group = await createGroup(deps, auth, { name: "Team" });
  if (!group.ok) throw new Error(group.error.code);
  expect((await addGroupMember(deps, auth, { groupId: group.value.id, userId: reader.userId })).ok).toBe(true);
  expect((await grantGroupAccess(deps, auth, { groupId: group.value.id, collectionId })).ok).toBe(true);
  const open = await createCollection(deps, auth, { name: "Public decisions", audience: "open", items: [] });
  if (!open.ok) throw new Error(open.error.code);
  for (const destination of [collectionId, open.value.id]) {
    const result = await configureMemoryPropagation(deps, auth, { roomId, collectionId: destination });
    expect(result.ok || result.error.code).toBe("propagation_would_widen_access");
  }
});

// fails if: a reader configures a route, a foreign workspace sees metadata or one Room's actor propagates another
it("isolates two workspaces and two Rooms and requires destination administration", async () => {
  const { deps, auth, roomId, collectionId, actor, input } = await scenario();
  const { auth: reader } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "reader", email: "reader@acme.test", name: "Reader" },
    "member",
  );
  const other = await ownerOfNewWorkspace(deps, { subject: "foreign", email: "foreign@else.test", name: "Foreign" });
  const otherRoom = await createRoom(deps, auth, { name: "Unrelated" });
  if (!otherRoom.ok) throw new Error(otherRoom.error.code);
  expect(
    (await addRoomMember(deps, auth, { roomId, userId: reader.userId, eventId: randomUUID() }, entryAccess)).ok,
  ).toBe(true);
  expect((await grantAccess(deps, auth, { collectionId, userId: reader.userId })).ok).toBe(true);
  const denied = await configureMemoryPropagation(deps, reader, { roomId, collectionId });
  expect(denied.ok || denied.error.code).toBe("forbidden");
  const foreign = await configureMemoryPropagation(deps, other.auth, { roomId, collectionId });
  expect(foreign.ok || foreign.error.code).toBe("room_not_found");
  const invisible = await configureMemoryPropagation(deps, reader, { roomId: otherRoom.value.id, collectionId });
  expect(invisible.ok || invisible.error.code).toBe("room_not_found");
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const read = await readCollectionMemory(deps, other.auth, { collectionId });
  expect(read.ok || read.error.code).toBe("collection_not_found");
  const { readCompanyMemory } = await import("./read-derived-memory.ts");
  expect(await readCompanyMemory(deps, other.auth)).toEqual({ ok: true, value: [] });
  expect((await propagateRoomMemory(deps, { ...actor, workspaceId: other.auth.workspaceId })).ok).toBe(false);
});

// fails if: retry/concurrent propagation duplicates a chain/destination or correction leaves a live old citation
it("retries and corrections retain one stable derivative identity and pin new immutable versions", async () => {
  const { deps, auth, roomId, collectionId, actor, input } = await scenario();
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const before = await readCollectionMemory(deps, auth, { collectionId });
  if (!before.ok || !before.value[0]) throw new Error("Missing derivative");
  const original = before.value[0];
  expect(
    (await Promise.all([propagateRoomMemory(deps, actor), propagateRoomMemory(deps, actor)])).every(
      (result) => result.ok,
    ),
  ).toBe(true);
  expect(await readCollectionMemory(deps, auth, { collectionId })).toEqual(before);
  const text = "We launch the beta on 17 January";
  const message = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!message.ok) throw new Error(message.error.code);
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: text,
        supersedesId: original.memoryVersionId,
        processedThroughSeq: message.value.event.seq,
        evidence: [{ seq: message.value.event.seq, start: 0, end: text.length, quote: text }],
      })
    ).ok,
  ).toBe(true);
  const after = await readCollectionMemory(deps, auth, { collectionId });
  expect(after.ok && after.value.map((item) => [item.derivativeId, item.statement])).toEqual([
    [original.derivativeId, text],
  ]);
  expect(after.ok && after.value[0]?.versionId).not.toBe(original.versionId);
  const stale = await readCollectionMemory(deps, auth, {
    collectionId,
    derivativeId: original.derivativeId,
    versionId: original.versionId,
  });
  expect(stale.ok || stale.error.code).toBe("memory_not_found");
});

// fails if: a cached reference or search returns text after any source lifecycle exception, with propagation idle
it.each(["contest", "retract", "erase"] as const)(
  "%s invalidates every descendant before search or citation without a propagation job",
  async (action) => {
    const { deps, auth, roomId, collectionId, actor, input } = await scenario();
    const next = await createCollection(deps, auth, { name: "Company decisions", items: [] });
    if (!next.ok) throw new Error(next.error.code);
    expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
    expect(
      (
        await configureMemoryPropagation(deps, auth, {
          roomId,
          collectionId: next.value.id,
          viaCollectionId: collectionId,
        })
      ).ok,
    ).toBe(true);
    expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
    const before = await readCollectionMemory(deps, auth, { collectionId: next.value.id, query: "beta" });
    if (!before.ok || !before.value[0]) throw new Error("Missing descendant");
    const cached = before.value[0];
    const { contestMemory, forgetMemory, eraseMemory } = await import("./change-memory.ts");
    const change = { contest: contestMemory, retract: forgetMemory, erase: eraseMemory }[action];
    expect((await change(deps, auth, { roomId, memoryId: cached.memoryVersionId, eventId: randomUUID() })).ok).toBe(
      true,
    );
    for (const destination of [collectionId, next.value.id]) {
      const found = await readCollectionMemory(deps, auth, { collectionId: destination, query: "beta" });
      expect(found.ok && found.value).toEqual([]);
    }
    const cite = await readCollectionMemory(deps, auth, { collectionId: next.value.id, versionId: cached.versionId });
    expect(cite.ok || cite.error.code).toBe("memory_not_found");
    // fails if: rejected derived versions are invisible to aggregate invalidation monitoring
    expect(deps.logger.lines.filter((line) => line.msg === "memory invalidation")).toMatchObject([
      { outcome: "observed", layer: "derivative", count: 1 },
      { outcome: "observed", layer: "derivative", count: 1 },
      { outcome: "observed", layer: "derivative", count: 1 },
    ]);
    const { listRoomEvents } = await import("../rooms/index.ts");
    const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
    expect(
      events.ok && events.value.events.filter((event) => event.type === "message.posted").map((event) => event.payload),
    ).toEqual([{ text: STATEMENT }]);
  },
);

// fails if: revocation in the Room or an intermediate Collection leaves a descendant visible or counted in company view
it.each(["room", "collection"] as const)(
  "revoking %s access hides the full descendant chain and company sources",
  async (source) => {
    const { deps, auth, roomId, collectionId, actor, input } = await scenario();
    const { auth: reader } = await personIn(
      deps,
      auth.workspaceId,
      { subject: "reader", email: "reader@acme.test", name: "Reader" },
      "member",
    );
    const next = await createCollection(deps, auth, { name: "Company decisions", items: [] });
    if (!next.ok) throw new Error(next.error.code);
    expect(
      (await addRoomMember(deps, auth, { roomId, userId: reader.userId, eventId: randomUUID() }, entryAccess)).ok,
    ).toBe(true);
    for (const destination of [collectionId, next.value.id])
      expect((await grantAccess(deps, auth, { collectionId: destination, userId: reader.userId })).ok).toBe(true);
    expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
    expect(
      (
        await configureMemoryPropagation(deps, auth, {
          roomId,
          collectionId: next.value.id,
          viaCollectionId: collectionId,
        })
      ).ok,
    ).toBe(true);
    expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
    const initial = await readCollectionMemory(deps, reader, { collectionId: next.value.id });
    if (!initial.ok || !initial.value[0]) throw new Error("Missing readable descendant");
    if (source === "room") {
      const { removeRoomMember } = await import("../rooms/index.ts");
      expect((await removeRoomMember(deps, auth, { roomId, userId: reader.userId, eventId: randomUUID() })).ok).toBe(
        true,
      );
    } else {
      const { revokeAccess } = await import("../library/index.ts");
      expect((await revokeAccess(deps, auth, { collectionId, userId: reader.userId })).ok).toBe(true);
    }
    const hidden = await readCollectionMemory(deps, reader, {
      collectionId: next.value.id,
      versionId: initial.value[0].versionId,
    });
    expect(hidden.ok || hidden.error.code).toBe("memory_not_found");
    const { readCompanyMemory } = await import("./read-derived-memory.ts");
    expect(await readCompanyMemory(deps, reader)).toEqual({ ok: true, value: [] });
  },
);

// fails if: the public changes after processing and old derivative versions remain distributed to new readers
it("a destination audience change invalidates descendants until every reader can read the sources", async () => {
  const { deps, auth, roomId, collectionId, actor, input } = await scenario();
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const { auth: outsider } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "outsider", email: "outsider@acme.test", name: "Outsider" },
    "member",
  );
  const { changeCollectionAudience } = await import("../library/index.ts");
  expect((await changeCollectionAudience(deps, auth, { collectionId, audience: "open" })).ok).toBe(true);
  const ownerRead = await readCollectionMemory(deps, auth, { collectionId });
  const otherRead = await readCollectionMemory(deps, outsider, { collectionId });
  expect(ownerRead.ok && ownerRead.value).toEqual([]);
  expect(otherRead.ok && otherRead.value).toEqual([]);
  expect((await propagateRoomMemory(deps, actor)).ok).toBe(true);
  const again = await readCollectionMemory(deps, auth, { collectionId });
  expect(again.ok && again.value).toEqual([]);
});

// fails if: a replayed maintenance cursor skips propagation after a primary version becomes effective or a prior job failed
it("a maintenance replay repairs propagation without rerunning the model", async () => {
  const { deps, auth, roomId, collectionId, actor, input } = await scenario();
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId })).ok).toBe(true);
  expect((await admitRoomMemory(deps, actor, { ...input, validFrom: new Date("2026-11-10T12:01:00Z") })).ok).toBe(true);
  const { listRoomEvents } = await import("../rooms/index.ts");
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  const throughSeq = events.value.events.at(-1)?.seq;
  if (!throughSeq) throw new Error("Missing cursor");
  const { advanceMaintenance } = await import("./maintenance.repo.ts");
  await deps.db.transaction((tx) =>
    advanceMaintenance(tx, actor, roomId, throughSeq, deps.clock.now(), deps.clock.now()),
  );
  deps.clock.now = () => new Date("2026-11-10T12:02:00Z");
  const { maintainRoomMemory } = await import("./maintain-room-memory.ts");
  const { FakeAgentRuntime } = await import("../../testing/fakes/agent-runtime.ts");
  const agentRuntime = new FakeAgentRuntime();
  expect((await maintainRoomMemory({ ...deps, agentRuntime }, actor, { throughSeq })).ok).toBe(true);
  const repaired = await readCollectionMemory(deps, auth, { collectionId });
  expect(repaired.ok && repaired.value.map((item) => item.statement)).toEqual([STATEMENT]);
  expect(agentRuntime.calls).toEqual([]);
});

// fails if: route configuration trusts the audience before waiting for a concurrent destination audience change
it("rechecks the destination audience under locks before configuring the route", async () => {
  const { deps, auth, roomId, collectionId } = await scenario();
  await personIn(deps, auth.workspaceId, { subject: "reader", email: "reader@acme.test", name: "Reader" }, "member");
  const { holdingWorkspace, startAndWait } = await import("../../testing/locks.ts");
  const { changeCollectionAudience } = await import("../library/index.ts");
  const pending = await holdingWorkspace(auth.workspaceId, async () => {
    const audience = await startAndWait(1, () =>
      changeCollectionAudience(deps, auth, { collectionId, audience: "open" }),
    );
    const route = await startAndWait(2, () => configureMemoryPropagation(deps, auth, { roomId, collectionId }));
    return { audience: audience.pending, route: route.pending };
  });
  expect((await pending.audience).ok).toBe(true);
  const route = await pending.route;
  expect(route.ok || route.error.code).toBe("propagation_would_widen_access");
});
