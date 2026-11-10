import { randomUUID } from "node:crypto";
import {
  CollectionResponse,
  DerivedMemoryResponse,
  MemoryPropagationResponse,
  Problem,
  toPublicId,
} from "@agora/contracts";
import { admitRoomMemory, contestMemory, createCollection, createRoom, postMessage } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: propagation is unavailable through authenticated API, ids leak bare or stale citations survive contest
it("configures automatic propagation and revalidates prefixed citations after contest", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const { auth } = owner;
  const room = await createRoom(deps, auth, { name: "Launch" });
  const collection = await createCollection(deps, auth, { name: "Launch decisions", items: [] });
  if (!room.ok || !collection.ok) throw new Error("Missing scenario");
  const roomId = room.value.id;
  const collectionId = toPublicId("collection", collection.value.id);
  const send = (path: string, method = "GET", body?: unknown, headers = owner.headers) =>
    app.request(path, {
      method,
      headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  expect(
    (
      await expectJson(
        await send("/memory-propagation/routes", "POST", { roomId: toPublicId("room", roomId), collectionId }),
        200,
        MemoryPropagationResponse,
      )
    ).configured,
  ).toBe(true);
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
          validFrom: deps.clock.now(),
          processedFromSeq: message.value.event.seq,
          processedThroughSeq: message.value.event.seq,
          evidence: [{ seq: message.value.event.seq, start: 0, end: text.length, quote: text }],
          extractor: { model: "extract", version: "1", configuration: "test" },
          verifier: { model: "verify", version: "1", configuration: "test" },
          verdict: "supported",
          validatedAt: deps.clock.now(),
        },
      )
    ).ok,
  ).toBe(true);
  const path = `/memory-propagation/collections/${collectionId}`;
  const read = await expectJson(await send(`${path}?query=beta`), 200, DerivedMemoryResponse);
  expect(read.items).toHaveLength(1);
  const item = read.items[0];
  if (!item) throw new Error("Missing derivative");
  expect(item.sources[0]?.authorId).toBe(toPublicId("user", auth.userId));
  const collectionRead = await send(`/collections/${collectionId}`);
  expect(collectionRead.status).toBe(200);
  const collectionBody = await expectJson(collectionRead, 200, CollectionResponse);
  expect(collectionBody.memory).toEqual(read.items);
  const citation = `${path}/${item.derivativeId}/${item.versionId}`;
  expect((await expectJson(await send(citation), 200, DerivedMemoryResponse)).items).toEqual(read.items);
  const { fromPublicId } = await import("@agora/contracts");
  const memoryId = fromPublicId("memory", item.memoryVersionId);
  if (!memoryId) throw new Error("Missing memory id");
  expect((await contestMemory(deps, auth, { roomId, memoryId, eventId: randomUUID() })).ok).toBe(true);
  expect((await expectJson(await send(citation), 404, Problem)).code).toBe("not_found");
  expect(await expectJson(await send("/memory-propagation/company"), 200, DerivedMemoryResponse)).toEqual({
    items: [],
  });
  const foreign = await ownerOfNewWorkspace(deps, { subject: "other", email: "other@else.test", name: "Other" });
  expect((await expectJson(await send(path, "GET", undefined, foreign.headers), 404, Problem)).code).toBe("not_found");
  expect((await expectJson(await app.request(path), 401, Problem)).code).toBe("unauthorized");
});
