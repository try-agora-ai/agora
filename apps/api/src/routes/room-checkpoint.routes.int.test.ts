import { randomUUID } from "node:crypto";
import { RoomMemoryResponse, toPublicId } from "@agora/contracts";
import { createRoom, maintainRoomMemory, postMessage, publishRoomCheckpoint } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: the existing memory endpoint drops continuity or publishes coverage outside the snapshot's contract
it("serves authorized continuity and consistent coverage through the existing panel endpoint", async () => {
  const deps = { ...makeTestDeps(), agentRuntime: new FakeAgentRuntime() };
  const owner = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const room = await createRoom(deps, owner.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const posted = await postMessage(deps, owner.auth, { roomId, eventId: randomUUID(), text: "Plan the beta launch" });
  if (!posted.ok) throw new Error(posted.error.code);
  const throughSeq = posted.value.event.seq;
  const actor = { type: "room_memory" as const, workspaceId: owner.auth.workspaceId, roomId };
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq });
  deps.agentRuntime.willReply(
    JSON.stringify({ summary: `Goal: beta planning (message #${throughSeq}).`, sourceSeqs: [throughSeq] }),
  );
  await publishRoomCheckpoint(deps, actor, throughSeq);
  const app = createApp(deps);
  const path = `/rooms/${toPublicId("room", roomId)}/memory`;
  const response = await expectJson(await app.request(path, { headers: owner.headers }), 200, RoomMemoryResponse);
  expect(response.coverage?.processedThroughSeq).toBe(throughSeq);
  expect(response.continuity).toEqual({ summary: `Goal: beta planning (message #${throughSeq}).`, pending: false });
  const other = await ownerOfNewWorkspace(deps, { subject: "linus", email: "linus@other.test", name: "Linus" });
  expect((await app.request(path, { headers: other.headers })).status).toBe(404);
});
