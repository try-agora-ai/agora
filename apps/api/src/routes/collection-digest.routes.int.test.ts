import { randomUUID } from "node:crypto";
import { CollectionDigestResponse, Problem, toPublicId } from "@agora/contracts";
import {
  admitRoomMemory,
  configureMemoryPropagation,
  contestMemory,
  createCollection,
  createRoom,
  generateCollectionDigest,
  postMessage,
} from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: digests are unavailable, leak bare ids, bypass authentication or serve stale pinned-week citations
it("reads prefixed weekly sources, rejects foreign readers and invalidates search and citation after contest", async () => {
  let now = new Date("2026-11-10T12:00:00Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const { auth } = owner;
  const room = await createRoom(deps, auth, { name: "Launch" });
  const collection = await createCollection(deps, auth, { name: "Launch decisions", items: [] });
  if (!room.ok || !collection.ok) throw new Error("Missing scenario");
  const roomId = room.value.id;
  expect((await configureMemoryPropagation(deps, auth, { roomId, collectionId: collection.value.id })).ok).toBe(true);
  const text = "We launch the beta on 10 January";
  const message = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!message.ok) throw new Error(message.error.code);
  expect(
    (
      await admitRoomMemory(
        deps,
        { type: "room_memory", workspaceId: auth.workspaceId, roomId },
        {
          roomId,
          eventId: randomUUID(),
          kind: "decision",
          statement: text,
          validFrom: now,
          processedFromSeq: 1,
          processedThroughSeq: message.value.event.seq,
          evidence: [{ seq: message.value.event.seq, start: 0, end: text.length, quote: text }],
          extractor: { model: "extract", version: "1", configuration: "test" },
          verifier: { model: "verify", version: "1", configuration: "test" },
          verdict: "supported",
          validatedAt: now,
        },
      )
    ).ok,
  ).toBe(true);
  now = new Date("2026-11-16T12:00:00Z");
  await generateCollectionDigest(deps, auth, collection.value.id);
  const app = createApp(deps);
  const path = `/memory-propagation/collections/${toPublicId("collection", collection.value.id)}/digests`;
  const read = await expectJson(await app.request(path, { headers: owner.headers }), 200, CollectionDigestResponse);
  const entry = read.digests[0]?.entries[0];
  expect(entry?.memory?.statement).toBe(text);
  expect(entry?.memory?.memoryVersionId).toMatch(/^memory_/);
  expect(entry?.versionId).toMatch(/^memoryversion_/);
  const foreign = await ownerOfNewWorkspace(deps, { subject: "foreign", email: "foreign@else.test", name: "Foreign" });
  expect((await expectJson(await app.request(path, { headers: foreign.headers }), 404, Problem)).code).toBe(
    "not_found",
  );
  expect((await expectJson(await app.request(path), 401, Problem)).code).toBe("unauthorized");
  const { fromPublicId } = await import("@agora/contracts");
  const memoryId = entry?.memory && fromPublicId("memory", entry.memory.memoryVersionId);
  if (!memoryId) throw new Error("Missing primary version");
  expect((await contestMemory(deps, auth, { roomId, memoryId, eventId: randomUUID() })).ok).toBe(true);
  expect(
    await expectJson(
      await app.request(`${path}?query=beta`, { headers: owner.headers }),
      200,
      CollectionDigestResponse,
    ),
  ).toEqual({ digests: [] });
  expect(
    (
      await expectJson(
        await app.request(`${path}?weekStart=2026-11-09T00:00:00.000Z`, { headers: owner.headers }),
        404,
        Problem,
      )
    ).code,
  ).toBe("not_found");
});
